# Design: Failure-Driven Feedback Loop

## Overview

Automatically detect agent failures and write operational lessons back into agent memory (designed in cross-session-memory.md). These lessons are injected into CLAUDE.md as a "Known Issues" section, creating a feedback loop where every failure becomes a permanent prevention mechanism.

## Dependency

This design depends on the cross-session memory system (cross-session-memory.md). Specifically, it uses:
- `MemoryStore.addFailure(pattern, lesson)` to write failure records
- `MemoryStore.getAgentMemory()` to read failures for injection
- The `## Known Issues` injection in `claudemd-builder.ts` (already designed in cross-session-memory.md)

## Package Impact

| Package | File | Change |
|---------|------|--------|
| `@claw/shared` | `src/types.ts` | Add `FailureTrigger` type (optional, for audit clarity) |
| `@claw/runtime` | `src/memory-store.ts` | Already designed: `addFailure()` with deduplication |
| `@claw/gateway` | `src/message-handler.ts` | Add failure detection hooks at 4 trigger points |

No new files needed. The feedback loop is implemented as detection logic in `message-handler.ts` that calls into the existing `MemoryStore`.

---

## Failure Detection Triggers

### Trigger 1: Query Timeout

**Detection point**: `message-handler.ts`, in the `catch` block (line ~207) and streaming error handling.

**Condition**: Error message contains `"timed out"`.

**Implementation**:

```typescript
// In the catch block of handleMessage(), after recordFailure(agentId):
if (errMsg.includes('timed out')) {
  this.recordFailureToMemory(agentId, {
    pattern: `Timeout on query type: ${this.classifyQuery(msg.text)}`,
    lesson: `Queries like "${msg.text.substring(0, 80)}..." tend to timeout. Break into smaller steps or use filters to limit output.`,
  });
}
```

### Trigger 2: Circuit Breaker Activation

**Detection point**: `message-handler.ts`, in `recordFailure()` method (line ~381), when `state.isOpen` transitions to `true`.

**Condition**: `state.failures >= CIRCUIT_BREAKER_THRESHOLD && !state.isOpen` (the moment the breaker opens).

**Implementation**:

```typescript
private recordFailure(agentId: string): void {
  // ...existing circuit breaker logic...

  if (state.failures >= CIRCUIT_BREAKER_THRESHOLD && !state.isOpen) {
    state.isOpen = true;
    log.error('Circuit breaker OPENED for agent', { agentId, failures: state.failures });

    // Record to memory
    this.recordFailureToMemory(agentId, {
      pattern: `Circuit breaker opened: ${state.failures} consecutive failures`,
      lesson: `Agent experienced ${state.failures} consecutive failures at ${new Date().toISOString()}. Recent queries may be hitting a systemic issue.`,
    });
  }
}
```

### Trigger 3: Guardrail Violation

**Detection point**: `message-handler.ts`, in the guardrail enforcement section (designed in guardrails.md).

**Condition**: `guardrailResult.passed === false`.

**Implementation**:

```typescript
// After guardrail check (in handleMessage, after checkGuardrails call):
if (!guardrailResult.passed) {
  const violationSummary = guardrailResult.violations
    .map(v => v.message)
    .join('; ');

  this.recordFailureToMemory(agentId, {
    pattern: `Guardrail violation: ${guardrailResult.violations[0].ruleType}`,
    lesson: `Output violated guardrails: ${violationSummary}. Ensure responses comply with configured output constraints.`,
  });
}
```

### Trigger 4: Repeated User Questions

**Detection point**: `message-handler.ts`, at the start of query processing (after routing, before sending to Claude).

**Condition**: Same user asks a semantically similar question within 5 minutes of their previous question. This suggests the previous answer was unsatisfactory.

**Implementation**:

```typescript
private readonly recentQueries = new Map<string, { text: string; timestamp: number }>();
private readonly REPEAT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Check if this looks like a repeated question (user unsatisfied with previous answer).
 */
private checkForRepeatQuestion(userId: string, agentId: string, text: string): boolean {
  const key = `${userId}:${agentId}`;
  const previous = this.recentQueries.get(key);

  // Always update the record for next comparison
  this.recentQueries.set(key, { text, timestamp: Date.now() });

  if (!previous) return false;
  if (Date.now() - previous.timestamp > this.REPEAT_WINDOW_MS) return false;

  // Simple similarity: check if the query shares significant keywords
  return this.isSimilarQuery(previous.text, text);
}

/**
 * Simple keyword-based similarity check.
 * Returns true if the two queries share > 50% of their significant words.
 */
private isSimilarQuery(a: string, b: string): boolean {
  const extractWords = (s: string): Set<string> => {
    const words = s.toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2); // Skip tiny words
    return new Set(words);
  };

  const wordsA = extractWords(a);
  const wordsB = extractWords(b);
  if (wordsA.size === 0 || wordsB.size === 0) return false;

  let overlap = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) overlap++;
  }

  const similarity = overlap / Math.min(wordsA.size, wordsB.size);
  return similarity > 0.5;
}
```

**Integration in handleMessage()**:

```typescript
// After routing, before sending to Claude:
const isRepeat = this.checkForRepeatQuestion(msg.userId, agentId, msg.text);
if (isRepeat) {
  log.info('Repeated question detected', { userId: msg.userId, agentId });
  // Record after the query completes (in the success path):
  // We note it here and check after query completion
}

// ...after successful query...
if (isRepeat) {
  this.recordFailureToMemory(agentId, {
    pattern: `Repeated question within 5min: ${this.classifyQuery(msg.text)}`,
    lesson: `Users are re-asking about "${msg.text.substring(0, 60)}..." shortly after receiving an answer. The previous response may have been incomplete or unclear. Provide more thorough answers for this type of query.`,
  });
}
```

---

## Helper Methods on MessageHandler

```typescript
/**
 * Record a failure to agent memory (non-blocking, never throws).
 */
private recordFailureToMemory(
  agentId: string,
  failure: { pattern: string; lesson: string },
): void {
  try {
    const memoryStore = this.claudeClient.getMemoryStore(agentId);
    const agentConfig = this.claudeClient.getAgentConfig(agentId);
    if (agentConfig?.memory?.enabled) {
      memoryStore.addFailure(failure.pattern, failure.lesson);
    }
  } catch (err) {
    log.warn('Failed to record failure to memory', {
      agentId,
      error: String(err),
    });
  }
}

/**
 * Classify a query into a general category for deduplication.
 * Returns a short label like "cost-query", "eks-operation", "general".
 */
private classifyQuery(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('cost') || lower.includes('billing') || lower.includes('spend')) return 'cost-query';
  if (lower.includes('eks') || lower.includes('kubernetes') || lower.includes('k8s')) return 'eks-operation';
  if (lower.includes('security') || lower.includes('iam') || lower.includes('policy')) return 'security-query';
  if (lower.includes('deploy') || lower.includes('release') || lower.includes('pipeline')) return 'deployment';
  return 'general';
}
```

---

## Deduplication Strategy

Deduplication is handled by `MemoryStore.addFailure()` (designed in cross-session-memory.md):

1. **Exact pattern match**: If a failure with the same `pattern` string (case-insensitive) already exists, increment `occurrences` and update `lastOccurredAt` instead of creating a new entry.
2. **Query classification**: The `classifyQuery()` helper groups similar queries into categories, so "EKS scaling timeout" and "EKS upgrade timeout" both map to pattern `"Timeout on query type: eks-operation"`, deduplicating naturally.
3. **Max entries**: `MemoryStore` enforces a cap of 50 failure records, pruning oldest entries when exceeded.

### Example Deduplication Flow

```
Query 1: "How much did we spend on EKS last month?" -> times out
  -> addFailure("Timeout on query type: cost-query", "Queries like 'How much did we spend...' tend to timeout...")
  -> Creates new record: { pattern: "Timeout on query type: cost-query", occurrences: 1 }

Query 2: "What's the billing breakdown for EKS?" -> times out
  -> addFailure("Timeout on query type: cost-query", "Queries like 'What's the billing breakdown...' tend to timeout...")
  -> Updates existing: { pattern: "Timeout on query type: cost-query", occurrences: 2, lesson: "...updated..." }
```

---

## Injection into CLAUDE.md

This is already designed in cross-session-memory.md. The `buildOperationalNotes()` function in `claudemd-builder.ts` reads `agent-memory.json` and formats the top 10 failures (by occurrence count) as a `## Known Issues` section.

### Example Output

```markdown
## Known Issues (auto-generated from operational data)
- Queries like cost analysis for large accounts tend to timeout. Break into smaller steps or use filters to limit output.
- Agent experienced 5 consecutive failures at 2026-03-12T10:30:00Z. Recent queries may be hitting a systemic issue.
- Output violated guardrails: Potential credential leak in output. Ensure responses comply with configured output constraints.
- Users are re-asking about EKS scaling shortly after receiving an answer. Provide more thorough answers for this type of query.
```

---

## Integration Summary

The feedback loop touches `message-handler.ts` at these specific locations:

| Location in message-handler.ts | Trigger | Action |
|---|---|---|
| `catch` block (~line 207) | Timeout error | `recordFailureToMemory` with timeout pattern |
| `recordFailure()` (~line 398) | Circuit breaker opens | `recordFailureToMemory` with breaker pattern |
| After guardrail check (new code) | Guardrail violation | `recordFailureToMemory` with violation pattern |
| Before query + after success | Repeated question <5min | `recordFailureToMemory` with repeat pattern |

All calls to `recordFailureToMemory` are non-blocking and wrapped in try-catch. A failure to write memory never affects the main query flow.

---

## Cleanup of `recentQueries` Map

The `recentQueries` map used for repeat detection should be periodically cleaned to prevent memory leaks:

```typescript
// Clean up entries older than REPEAT_WINDOW_MS
// Called from the existing session cleanup interval
cleanupRecentQueries(): void {
  const now = Date.now();
  for (const [key, entry] of this.recentQueries) {
    if (now - entry.timestamp > this.REPEAT_WINDOW_MS) {
      this.recentQueries.delete(key);
    }
  }
}
```

This can be called alongside the existing `SessionManager.cleanup()` that runs on a periodic timer.

---

## Edge Cases

1. **Memory disabled**: `recordFailureToMemory` checks `memory.enabled` and silently returns if disabled.
2. **Disk write failure**: Caught and logged; does not affect the query response.
3. **Rapid repeated failures**: Deduplication via `addFailure` prevents flooding the memory file.
4. **False positive repeat detection**: The 50% keyword overlap threshold may occasionally flag unrelated queries. This is acceptable -- a few extra lessons in Known Issues is harmless and they'll be pushed out by more relevant entries over time.
5. **Streaming path**: Timeout and error detection in `handleStreamingQuery` follow the same pattern (call `recordFailureToMemory` in the error handler).
6. **Circuit breaker resets**: When the breaker closes (successful request), the failure record remains in memory. This is intentional -- the lesson is still valuable even after recovery.
