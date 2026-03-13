# Design: Agent Guardrails System

## Overview

Extend `config.yaml` with a `guardrails` section that declares business-level output constraints. The guardrails are enforced in `message-handler.ts` after Claude's response is received but before it is sent to the user. Violations are logged to the audit system.

## Package Impact

| Package | File | Change |
|---------|------|--------|
| `@claw/shared` | `src/types.ts` | Add `GuardrailConfig`, `GuardrailPattern`, `ViolationAction` types |
| `@claw/runtime` | `src/agent-loader.ts` | Parse guardrails section from config.yaml |
| `@claw/runtime` | `src/guardrail-checker.ts` | New file: guardrail enforcement logic |
| `@claw/gateway` | `src/message-handler.ts` | Call guardrail checker before sending reply |

Dependency direction preserved: shared <- runtime <- gateway.

---

## Type Definitions

Add to `packages/shared/src/types.ts`:

```typescript
// ─── Guardrail Config ──────────────────────────────────────────────

export type ViolationAction = 'warn' | 'block' | 'retry';

export interface GuardrailPattern {
  /** Regex pattern string (will be compiled with RegExp) */
  pattern: string;
  /** Human-readable message explaining why this pattern matters */
  message: string;
}

export interface GuardrailConfig {
  /** Output must match at least one of these patterns to pass */
  outputMustContain: GuardrailPattern[];
  /** Output must NOT match any of these patterns */
  outputMustNotContain: GuardrailPattern[];
  /** Maximum response length in characters. 0 = unlimited. */
  maxResponseLength: number;
  /** What to do when a guardrail is violated */
  onViolation: ViolationAction;
}

export interface GuardrailViolation {
  /** Which rule type was violated */
  ruleType: 'must_contain' | 'must_not_contain' | 'max_length';
  /** The pattern that triggered (or 'max_response_length' for length) */
  pattern: string;
  /** The human-readable violation message */
  message: string;
}
```

### AgentConfig Extension

Add an optional field to `AgentConfig`:

```typescript
export interface AgentConfig {
  // ...existing fields...
  /** Optional guardrail configuration for output validation */
  guardrails?: GuardrailConfig;
}
```

---

## config.yaml Schema

The guardrails section uses nested YAML. Since `parseSimpleYaml` in `config.ts` only handles flat key:value pairs, the agent-level `config.yaml` parser in `agent-loader.ts` needs enhanced parsing for the guardrails block.

### Example config.yaml

```yaml
name: ops-assistant
model: us.anthropic.claude-sonnet-4-6-v1
allowed_tools: "Bash(git*:deny),Read,Glob,Grep"
timeout_ms: "300000"
max_turns: "20"

guardrails:
  output_must_contain:
    - pattern: "```"
      message: "Response should include code blocks or structured output"
    - pattern: "Source:|Reference:|Based on"
      message: "Response should cite data sources"

  output_must_not_contain:
    - pattern: "DROP TABLE|DELETE FROM|rm -rf /"
      message: "Destructive operations detected in output"
    - pattern: "password|secret|access.key"
      message: "Potential credential leak in output"

  max_response_length: 8000

  on_violation: warn
```

### Parsing Strategy

Since `parseSimpleYaml` cannot handle nested structures, the guardrails block will be parsed with a dedicated function in `agent-loader.ts`. The approach:

1. The existing `parseSimpleYaml` call continues to parse flat fields (name, model, etc.)
2. A new `parseGuardrails(rawYaml: string): GuardrailConfig | undefined` function extracts the guardrails block by:
   - Finding the line `guardrails:` in the raw YAML
   - Parsing the indented block below it using indentation-based grouping
   - Mapping to the `GuardrailConfig` interface

```typescript
function parseGuardrails(rawYaml: string): GuardrailConfig | undefined {
  const lines = rawYaml.split('\n');
  const guardrailStart = lines.findIndex(l => l.trim() === 'guardrails:');
  if (guardrailStart === -1) return undefined;

  // Extract indented block
  const block: string[] = [];
  for (let i = guardrailStart + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.match(/^\s/)) {
      block.push(line);
    } else {
      break; // Hit a non-indented line = end of guardrails block
    }
  }

  const config: GuardrailConfig = {
    outputMustContain: [],
    outputMustNotContain: [],
    maxResponseLength: 0,
    onViolation: 'warn',
  };

  let currentSection: 'must_contain' | 'must_not_contain' | null = null;
  let currentPattern: Partial<GuardrailPattern> | null = null;

  for (const line of block) {
    const trimmed = line.trim();
    if (trimmed === 'output_must_contain:') {
      currentSection = 'must_contain';
    } else if (trimmed === 'output_must_not_contain:') {
      currentSection = 'must_not_contain';
    } else if (trimmed.startsWith('max_response_length:')) {
      config.maxResponseLength = parseInt(trimmed.split(':')[1].trim(), 10) || 0;
    } else if (trimmed.startsWith('on_violation:')) {
      const val = trimmed.split(':')[1].trim() as ViolationAction;
      if (['warn', 'block', 'retry'].includes(val)) {
        config.onViolation = val;
      }
    } else if (trimmed.startsWith('- pattern:')) {
      // Flush previous pattern
      if (currentPattern?.pattern && currentSection) {
        const entry = { pattern: currentPattern.pattern, message: currentPattern.message || '' };
        if (currentSection === 'must_contain') config.outputMustContain.push(entry);
        else config.outputMustNotContain.push(entry);
      }
      currentPattern = { pattern: extractQuotedValue(trimmed, 'pattern') };
    } else if (trimmed.startsWith('message:')) {
      if (currentPattern) {
        currentPattern.message = extractQuotedValue(trimmed, 'message');
      }
    }
  }

  // Flush last pattern
  if (currentPattern?.pattern && currentSection) {
    const entry = { pattern: currentPattern.pattern, message: currentPattern.message || '' };
    if (currentSection === 'must_contain') config.outputMustContain.push(entry);
    else config.outputMustNotContain.push(entry);
  }

  return config;
}

function extractQuotedValue(line: string, key: string): string {
  const idx = line.indexOf(key + ':');
  if (idx === -1) return '';
  let val = line.slice(idx + key.length + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  return val;
}
```

---

## Guardrail Checker

New file: `packages/runtime/src/guardrail-checker.ts`

```typescript
import { GuardrailConfig, GuardrailViolation } from '@claw/shared';

export interface GuardrailResult {
  passed: boolean;
  violations: GuardrailViolation[];
}

/**
 * Check agent output against guardrail rules.
 * Returns a result indicating whether the output passed all checks.
 */
export function checkGuardrails(
  output: string,
  config: GuardrailConfig,
): GuardrailResult {
  const violations: GuardrailViolation[] = [];

  // 1. Check max_response_length
  if (config.maxResponseLength > 0 && output.length > config.maxResponseLength) {
    violations.push({
      ruleType: 'max_length',
      pattern: `max_response_length: ${config.maxResponseLength}`,
      message: `Response length (${output.length}) exceeds maximum (${config.maxResponseLength})`,
    });
  }

  // 2. Check output_must_not_contain (blocklist)
  for (const rule of config.outputMustNotContain) {
    try {
      const regex = new RegExp(rule.pattern, 'i');
      if (regex.test(output)) {
        violations.push({
          ruleType: 'must_not_contain',
          pattern: rule.pattern,
          message: rule.message,
        });
      }
    } catch {
      // Invalid regex - skip this rule, log warning
    }
  }

  // 3. Check output_must_contain (allowlist - at least one pattern must match)
  //    Only check if there are must_contain rules defined
  if (config.outputMustContain.length > 0) {
    const anyMatch = config.outputMustContain.some(rule => {
      try {
        return new RegExp(rule.pattern, 'i').test(output);
      } catch {
        return false;
      }
    });

    if (!anyMatch) {
      // Report the first must_contain rule as the violation
      const rule = config.outputMustContain[0];
      violations.push({
        ruleType: 'must_contain',
        pattern: rule.pattern,
        message: rule.message,
      });
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
```

### Design Decisions

- **must_not_contain**: Each pattern is checked independently. Any match is a violation.
- **must_contain**: At least one of the listed patterns must match. This is an OR condition -- the agent's output should contain at least one of the expected patterns. Requiring ALL patterns to match would be too restrictive.
- **Regex flags**: Case-insensitive (`i`) by default. This catches `DROP TABLE`, `drop table`, etc.
- **Invalid regex**: Silently skipped with a log warning. A misconfigured pattern should not crash the system.

---

## Enforcement Flow in `message-handler.ts`

The guardrail check is inserted into the message handling pipeline **after** `filterOutput` and **before** `sendReply`.

### Non-streaming Path

In `handleMessage()`, after line ~189 (`result.text = filterOutput(...)`):

```typescript
// Guardrail check
const agentConfig = this.claudeClient.getAgentConfig(agentId);
if (agentConfig?.guardrails) {
  const guardrailResult = checkGuardrails(result.text, agentConfig.guardrails);
  if (!guardrailResult.passed) {
    const action = agentConfig.guardrails.onViolation;

    // Log violations to audit
    log.warn('Guardrail violation', {
      agentId,
      userId: msg.userId,
      action,
      violations: guardrailResult.violations,
    });

    if (action === 'block') {
      await adapter.sendReply(msg,
        'The response was blocked by a guardrail policy. Please rephrase your question.'
      ).catch(() => {});
      return;
    }

    if (action === 'retry') {
      // Re-query once with a guardrail hint appended
      const retryMessage = `${msg.text}\n\n[System: Previous response violated guardrails: ${guardrailResult.violations.map(v => v.message).join('; ')}. Please adjust your response.]`;
      const retryOpts = { ...queryOpts, userMessage: retryMessage };
      try {
        const retryResult = await this.claudeClient.query(retryOpts);
        retryResult.text = filterOutput(retryResult.text, agentWorkDir);
        // Check again (but don't retry infinitely)
        const retryCheck = checkGuardrails(retryResult.text, agentConfig.guardrails);
        if (!retryCheck.passed) {
          // Retry also failed - fall through to warn behavior
          result.text += `\n\n---\n⚠️ Warning: ${retryCheck.violations.map(v => v.message).join('; ')}`;
        } else {
          result.text = retryResult.text;
        }
      } catch {
        // Retry failed - send original with warning
        result.text += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
      }
    }

    if (action === 'warn') {
      // Append warning to the response but still send it
      result.text += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
    }
  }
}
```

### Streaming Path

In `handleStreamingQuery()`, the guardrail check happens on the `fullText` when the `done` chunk is received (before the final `updateReply` or `sendReply`):

```typescript
if (chunk.type === 'done') {
  // ...existing code...
  let finalText = filterOutput(fullText || chunk.content, agentWorkDir);

  // Guardrail check on final streamed output
  const agentConfig = this.claudeClient.getAgentConfig(agentId);
  if (agentConfig?.guardrails) {
    const guardrailResult = checkGuardrails(finalText, agentConfig.guardrails);
    if (!guardrailResult.passed) {
      const action = agentConfig.guardrails.onViolation;
      log.warn('Guardrail violation (streaming)', {
        agentId, userId: msg.userId, action,
        violations: guardrailResult.violations,
      });

      if (action === 'block') {
        finalText = 'The response was blocked by a guardrail policy. Please rephrase your question.';
      } else {
        // For streaming, retry is not practical. Treat retry same as warn.
        finalText += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
      }
    }
  }

  // Final update...
}
```

Note: In streaming mode, `retry` is treated as `warn` because the response has already been partially delivered to the user.

---

## Required Helper on ClaudeClient

Add a method to `ClaudeClient` to expose agent config:

```typescript
getAgentConfig(agentId: string): AgentConfig | undefined {
  return this.agents.get(agentId);
}
```

This is needed because `message-handler.ts` needs access to guardrail config but currently only has access to `ClaudeClient`, not the agents map directly.

---

## Audit Logging

Guardrail violations are logged via the existing `Logger` infrastructure:

```typescript
log.warn('Guardrail violation', {
  agentId,
  userId: msg.userId,
  platform: msg.platform,
  action: config.onViolation,
  violations: violations.map(v => ({
    ruleType: v.ruleType,
    pattern: v.pattern,
    message: v.message,
  })),
});
```

Additionally, the `AuditEntry` can be extended with an optional `guardrailViolations` field:

```typescript
export interface AuditEntry {
  // ...existing fields...
  /** Guardrail violations detected on this query's output */
  guardrailViolations?: GuardrailViolation[];
}
```

---

## Error Message Templates

| Violation Type | Action | User-Facing Message |
|---|---|---|
| `must_not_contain` match | `block` | "The response was blocked by a guardrail policy. Please rephrase your question." |
| `must_not_contain` match | `warn` | Original response + `\n\n---\n⚠️ Warning: {rule.message}` |
| `must_not_contain` match | `retry` | Re-query with hint; if retry also fails, fall through to warn |
| `must_contain` no match | `block` | "The response was blocked by a guardrail policy. Please rephrase your question." |
| `must_contain` no match | `warn` | Original response + `\n\n---\n⚠️ Warning: {rule.message}` |
| `max_length` exceeded | `block` | "The response was blocked by a guardrail policy. Please rephrase your question." |
| `max_length` exceeded | `warn` | Original response (truncated to limit) + `\n\n---\n⚠️ Warning: Response length exceeded maximum` |
| Any | `retry` (streaming) | Treated as `warn` (retry not practical for streams) |

---

## Edge Cases

1. **No guardrails configured**: The guardrail check is skipped entirely (null check on `agentConfig.guardrails`).
2. **Empty pattern arrays**: `must_contain` with empty array = no check. `must_not_contain` with empty array = no check.
3. **Invalid regex in pattern**: Skipped with a warning log. The system does not crash.
4. **Retry also violates guardrails**: Falls through to warn behavior (appends warning). No infinite retry loops.
5. **Very short responses**: A response like "Yes" might fail `must_contain` for code blocks. This is by design -- the agent config author should tune patterns for their use case.
6. **Guardrails on empty response**: If `result.text` is empty, the existing empty-response handling in `message-handler.ts` takes precedence (line ~191).
