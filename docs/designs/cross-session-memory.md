# Design: Cross-Session Memory System

## Overview

Implement a dual-layer persistent memory system: Agent-level shared memory (operational lessons, failure patterns) and User-level personal memory (preferences, context, interaction stats). Memory survives session expiration and agent config reloads.

## Package Impact

| Package | File | Change |
|---------|------|--------|
| `@claw/shared` | `src/types.ts` | Add `AgentMemory`, `UserMemory`, related interfaces |
| `@claw/runtime` | `src/memory-store.ts` | New file: read/write/cleanup memory JSON files |
| `@claw/runtime` | `src/claudemd-builder.ts` | Inject agent operational notes into CLAUDE.md |
| `@claw/runtime` | `src/claude-client.ts` | Inject user context before message; parse `<memory>` tags after response |
| `@claw/gateway` | `src/message-handler.ts` | Update user stats post-query; handle `/remember`, `/forget` commands |

---

## Type Definitions

Add to `packages/shared/src/types.ts`:

```typescript
// ─── Agent Memory ──────────────────────────────────────────────────

export interface FailureRecord {
  /** Short description of the failure pattern */
  pattern: string;
  /** Operational lesson learned */
  lesson: string;
  /** When this was first observed */
  firstOccurredAt: string;  // ISO 8601
  /** When this was last observed */
  lastOccurredAt: string;   // ISO 8601
  /** How many times this has been observed */
  occurrences: number;
}

export interface OperationalPattern {
  /** Description of the pattern */
  description: string;
  /** Recommended approach */
  bestApproach: string;
  /** Confidence level */
  confidence: 'low' | 'medium' | 'high';
}

export interface AgentMemory {
  version: 1;
  lastUpdated: string;  // ISO 8601
  failures: FailureRecord[];
  patterns: OperationalPattern[];
}

// ─── User Memory ───────────────────────────────────────────────────

export interface UserPreferences {
  language?: string;
  outputFormat?: string;
  verbosity?: string;
}

export interface UserContextEntry {
  key: string;
  value: string;
  setAt: string;  // ISO 8601
}

export interface RecentTopic {
  topic: string;
  lastMentioned: string;  // ISO 8601
}

export interface UserStats {
  totalQueries: number;
  avgResponseTimeMs: number;
  mostUsedSkills: string[];
}

export interface UserMemory {
  userId: string;
  displayName: string;
  lastActiveAt: string;  // ISO 8601
  preferences: UserPreferences;
  context: UserContextEntry[];
  recentTopics: RecentTopic[];
  stats: UserStats;
}
```

### AgentConfig Extension

```typescript
export interface AgentConfig {
  // ...existing fields...
  /** Memory system configuration */
  memory?: {
    enabled: boolean;
    /** Max chars for user context injection (default 500) */
    userContextMaxChars: number;
    /** Max chars for agent notes injection (default 1500) */
    agentNotesMaxChars: number;
  };
}
```

---

## File Layout on Disk

```
agents/{agent-name}/
  config.yaml
  CLAUDE.md
  knowledge/
  skills/
  .memory/                          # Created automatically
    agent-memory.json               # Agent-level shared memory
    users/
      feishu__ou_abc123.json        # User-level memory (: replaced with __)
      slack__U12345.json
```

The `.memory/` directory is created on first write. User ID is sanitized for filesystem safety (replace `:` with `__`, remove path separators).

---

## MemoryStore Class

New file: `packages/runtime/src/memory-store.ts`

```typescript
import * as fs from 'fs';
import * as path from 'path';
import { Logger, AgentMemory, UserMemory, FailureRecord } from '@claw/shared';

const log = new Logger('memory-store');

const MAX_FILE_SIZE_BYTES = 50 * 1024; // 50KB per file
const MAX_FAILURE_RECORDS = 50;
const MAX_USER_CONTEXT_ENTRIES = 20;
const MAX_RECENT_TOPICS = 10;

export class MemoryStore {
  private readonly agentDir: string;
  private readonly memoryDir: string;
  private readonly usersDir: string;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
    this.memoryDir = path.join(agentDir, '.memory');
    this.usersDir = path.join(this.memoryDir, 'users');
  }

  // ─── Agent Memory ─────────────────────────────────────────────

  getAgentMemory(): AgentMemory {
    const filePath = path.join(this.memoryDir, 'agent-memory.json');
    return this.readJsonFile<AgentMemory>(filePath, {
      version: 1,
      lastUpdated: new Date().toISOString(),
      failures: [],
      patterns: [],
    });
  }

  writeAgentMemory(memory: AgentMemory): void {
    memory.lastUpdated = new Date().toISOString();
    this.enforceAgentLimits(memory);
    const filePath = path.join(this.memoryDir, 'agent-memory.json');
    this.writeJsonFile(filePath, memory);
  }

  addFailure(pattern: string, lesson: string): void {
    const memory = this.getAgentMemory();

    // Deduplication: check if a similar failure already exists
    const existing = memory.failures.find(f =>
      f.pattern.toLowerCase() === pattern.toLowerCase()
    );

    if (existing) {
      existing.occurrences++;
      existing.lastOccurredAt = new Date().toISOString();
      existing.lesson = lesson; // Update lesson with latest
    } else {
      memory.failures.push({
        pattern,
        lesson,
        firstOccurredAt: new Date().toISOString(),
        lastOccurredAt: new Date().toISOString(),
        occurrences: 1,
      });
    }

    this.writeAgentMemory(memory);
    log.info('Failure recorded', { pattern, isNew: !existing });
  }

  // ─── User Memory ──────────────────────────────────────────────

  getUserMemory(userId: string): UserMemory {
    const filePath = this.userFilePath(userId);
    return this.readJsonFile<UserMemory>(filePath, {
      userId,
      displayName: '',
      lastActiveAt: new Date().toISOString(),
      preferences: {},
      context: [],
      recentTopics: [],
      stats: {
        totalQueries: 0,
        avgResponseTimeMs: 0,
        mostUsedSkills: [],
      },
    });
  }

  writeUserMemory(userId: string, memory: UserMemory): void {
    memory.lastActiveAt = new Date().toISOString();
    this.enforceUserLimits(memory);
    const filePath = this.userFilePath(userId);
    this.writeJsonFile(filePath, memory);
  }

  /**
   * Update user stats after a successful query.
   */
  updateUserStats(
    userId: string,
    userName: string,
    durationMs: number,
    topic?: string,
  ): void {
    const memory = this.getUserMemory(userId);
    memory.displayName = userName || memory.displayName;
    memory.stats.totalQueries++;

    // Running average for response time
    const n = memory.stats.totalQueries;
    memory.stats.avgResponseTimeMs = Math.round(
      ((n - 1) * memory.stats.avgResponseTimeMs + durationMs) / n
    );

    // Update recent topics
    if (topic) {
      const existing = memory.recentTopics.find(t => t.topic === topic);
      if (existing) {
        existing.lastMentioned = new Date().toISOString();
      } else {
        memory.recentTopics.push({
          topic,
          lastMentioned: new Date().toISOString(),
        });
      }
    }

    this.writeUserMemory(userId, memory);
  }

  /**
   * Add a user context entry (from /remember command or <memory> tag).
   */
  setUserContext(userId: string, key: string, value: string): void {
    const memory = this.getUserMemory(userId);
    const existing = memory.context.find(c => c.key === key);
    if (existing) {
      existing.value = value;
      existing.setAt = new Date().toISOString();
    } else {
      memory.context.push({ key, value, setAt: new Date().toISOString() });
    }
    this.writeUserMemory(userId, memory);
    log.info('User context set', { userId, key });
  }

  /**
   * Clear all user memory (from /forget command).
   */
  clearUserMemory(userId: string): void {
    const filePath = this.userFilePath(userId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      log.info('User memory cleared', { userId });
    }
  }

  // ─── Internal helpers ─────────────────────────────────────────

  private userFilePath(userId: string): string {
    // Sanitize userId for filesystem: replace : with __, remove path separators
    const safe = userId.replace(/:/g, '__').replace(/[\/\\]/g, '_');
    return path.join(this.usersDir, `${safe}.json`);
  }

  private readJsonFile<T>(filePath: string, defaultValue: T): T {
    try {
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf-8');
        return JSON.parse(content) as T;
      }
    } catch (err) {
      log.warn('Failed to read memory file', { filePath, error: String(err) });
    }
    return defaultValue;
  }

  private writeJsonFile(filePath: string, data: unknown): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const content = JSON.stringify(data, null, 2);

    // Atomic write: write to temp file then rename
    const tmpPath = filePath + '.tmp';
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);

    log.debug('Memory file written', { filePath, sizeBytes: content.length });
  }

  private enforceAgentLimits(memory: AgentMemory): void {
    // Keep most recent failures, sorted by lastOccurredAt desc
    if (memory.failures.length > MAX_FAILURE_RECORDS) {
      memory.failures.sort((a, b) =>
        new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime()
      );
      memory.failures = memory.failures.slice(0, MAX_FAILURE_RECORDS);
    }
  }

  private enforceUserLimits(memory: UserMemory): void {
    // Limit context entries
    if (memory.context.length > MAX_USER_CONTEXT_ENTRIES) {
      memory.context.sort((a, b) =>
        new Date(b.setAt).getTime() - new Date(a.setAt).getTime()
      );
      memory.context = memory.context.slice(0, MAX_USER_CONTEXT_ENTRIES);
    }

    // Limit recent topics
    if (memory.recentTopics.length > MAX_RECENT_TOPICS) {
      memory.recentTopics.sort((a, b) =>
        new Date(b.lastMentioned).getTime() - new Date(a.lastMentioned).getTime()
      );
      memory.recentTopics = memory.recentTopics.slice(0, MAX_RECENT_TOPICS);
    }

    // Check overall file size (approximate)
    const approxSize = JSON.stringify(memory).length;
    if (approxSize > MAX_FILE_SIZE_BYTES) {
      // Aggressively trim: halve context and topics
      memory.context = memory.context.slice(0, Math.ceil(memory.context.length / 2));
      memory.recentTopics = memory.recentTopics.slice(0, Math.ceil(memory.recentTopics.length / 2));
      log.warn('User memory trimmed due to size limit', { userId: memory.userId, approxSize });
    }
  }
}
```

---

## Concurrency Safety

Multiple users may trigger writes to the same agent memory file simultaneously. The design handles this:

1. **Atomic writes**: All file writes use write-to-temp-then-rename (`fs.writeFile` + `fs.rename`), which is atomic on POSIX systems.
2. **Read-modify-write**: Each write reads the current state, modifies, and writes back. In the unlikely event of a race condition, the last write wins. For counter-based fields (occurrences, totalQueries), a lost increment is acceptable.
3. **No file locking**: The overhead of file locking is not justified for the expected write frequency (once per query). The worst case is a lost counter increment, not data corruption.
4. **User memory isolation**: Each user has their own file, so user memory writes never contend with each other.

---

## Injection: Agent Operational Notes

### Where: `claudemd-builder.ts`

Add a new section to `buildClaudeMd` after skills:

```typescript
// 4. Agent operational notes (from memory)
const memoryDir = path.join(agentDir, '.memory');
const agentMemoryPath = path.join(memoryDir, 'agent-memory.json');
if (fs.existsSync(agentMemoryPath)) {
  const notesSection = buildOperationalNotes(agentMemoryPath, agentNotesMaxChars);
  if (notesSection) {
    parts.push('');
    parts.push(notesSection);
    sectionsCount++;
  }
}
```

### Format

```typescript
const MAX_INJECTED_LESSONS = 10;

function buildOperationalNotes(
  agentMemoryPath: string,
  maxChars: number = 1500,
): string | null {
  try {
    const raw = fs.readFileSync(agentMemoryPath, 'utf-8');
    const memory: AgentMemory = JSON.parse(raw);

    if (memory.failures.length === 0) return null;

    const lines: string[] = ['## Known Issues (auto-generated from operational data)'];
    let usedChars = lines[0].length;

    // Sort by occurrences desc, then by lastOccurredAt desc
    const sorted = [...memory.failures]
      .sort((a, b) => b.occurrences - a.occurrences ||
        new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime())
      .slice(0, MAX_INJECTED_LESSONS);

    for (const f of sorted) {
      const entry = `- ${f.lesson}`;
      if (usedChars + entry.length + 1 > maxChars) break;
      lines.push(entry);
      usedChars += entry.length + 1;
    }

    return lines.length > 1 ? lines.join('\n') : null;
  } catch {
    return null;
  }
}
```

### Example Output in CLAUDE.md

```markdown
## Known Issues (auto-generated from operational data)
- Large cross-account queries may timeout. Use --query filters to limit output.
- Alibaba Cloud aliyun CLI may fail if profile is not configured. Check with `aliyun configure list` first.
- Cost report queries for accounts with 1000+ resources should be paginated.
```

---

## Injection: User Context

### Where: `claude-client.ts`

In the `query()` and `queryStream()` methods, before passing `userMessage` to the CLI, prepend user context.

### Modified `query()` Method

```typescript
async query(opts: QueryOptions): Promise<QueryResult> {
  // ...existing setup code...

  // Inject user context from memory
  let effectiveMessage = opts.userMessage;
  const agentConfig = this.agents.get(agentId);
  if (agentConfig?.memory?.enabled) {
    const memoryStore = this.getMemoryStore(agentId);
    const userMemory = memoryStore.getUserMemory(`${platform}:${userId}`);
    const userContext = formatUserContext(userMemory, agentConfig.memory.userContextMaxChars);
    if (userContext) {
      effectiveMessage = `${userContext}\n\n${opts.userMessage}`;
    }
  }

  // Use effectiveMessage instead of opts.userMessage in buildArgs
  const args = this.buildArgs(agentConfig, effectiveMessage, existingSessionId);
  // ...rest of method...
}
```

### `formatUserContext` Function

```typescript
function formatUserContext(memory: UserMemory, maxChars: number = 500): string | null {
  if (!memory.displayName && memory.context.length === 0 && memory.recentTopics.length === 0) {
    return null;
  }

  const lines: string[] = ['[User Context]'];
  let usedChars = lines[0].length;

  // Basic info line
  const infoParts: string[] = [];
  if (memory.displayName) infoParts.push(`Name: ${memory.displayName}`);
  if (memory.preferences.language) infoParts.push(`Language: ${memory.preferences.language}`);
  if (memory.preferences.outputFormat) infoParts.push(`Preferred output: ${memory.preferences.outputFormat}`);
  if (memory.preferences.verbosity) infoParts.push(memory.preferences.verbosity);

  if (infoParts.length > 0) {
    const infoLine = infoParts.join(' | ');
    if (usedChars + infoLine.length < maxChars) {
      lines.push(infoLine);
      usedChars += infoLine.length;
    }
  }

  // Context entries
  if (memory.context.length > 0) {
    const contextStr = 'Known context: ' + memory.context.map(c => `${c.key}: ${c.value}`).join('. ') + '.';
    if (usedChars + contextStr.length < maxChars) {
      lines.push(contextStr);
      usedChars += contextStr.length;
    }
  }

  // Recent topics
  if (memory.recentTopics.length > 0) {
    const topicStr = 'Recent topics: ' + memory.recentTopics
      .slice(0, 3)
      .map(t => t.topic)
      .join(', ');
    if (usedChars + topicStr.length < maxChars) {
      lines.push(topicStr);
      usedChars += topicStr.length;
    }
  }

  // Stats
  if (memory.stats.totalQueries > 0) {
    const statsStr = `Total interactions: ${memory.stats.totalQueries} queries`;
    if (usedChars + statsStr.length < maxChars) {
      lines.push(statsStr);
    }
  }

  lines.push('[End User Context]');

  return lines.length > 2 ? lines.join('\n') : null; // > 2 means we have content beyond the brackets
}
```

### Example Injected User Context

```
[User Context]
Name: Warren | Language: zh-CN | Preferred output: table, concise
Known context: role: SA, responsible for customer X and Y. primary_accounts: Account A (prod), Account B (staging).
Recent topics: EKS cost optimization for customer X
Total interactions: 47 queries
[End User Context]

How much did customer X spend on EKS last month?
```

---

## `<memory>` Tag Parsing

After receiving Claude's response, parse `<memory>` tags to extract agent-initiated memory writes.

### Tag Format

The agent can include `<memory>` tags in its response:

```
<memory key="preferred_region">The user prefers us-west-2 for all deployments</memory>
```

### Parser (in `claude-client.ts`)

```typescript
interface MemoryTag {
  key: string;
  value: string;
}

function parseMemoryTags(text: string): { cleanText: string; tags: MemoryTag[] } {
  const tags: MemoryTag[] = [];
  const cleanText = text.replace(
    /<memory\s+key="([^"]+)">([\s\S]*?)<\/memory>/g,
    (_match, key: string, value: string) => {
      tags.push({ key: key.trim(), value: value.trim() });
      return ''; // Remove tag from output
    },
  );
  return { cleanText: cleanText.trim(), tags };
}
```

### Integration Point

In `ClaudeClient.query()`, after `parseJsonOutput`:

```typescript
const { text, sessionId } = this.parseJsonOutput(rawOutput);

// Parse and process memory tags
const { cleanText, tags } = parseMemoryTags(text);
if (tags.length > 0 && agentConfig?.memory?.enabled) {
  const memoryStore = this.getMemoryStore(agentId);
  const memoryUserId = `${platform}:${userId}`;
  for (const tag of tags) {
    memoryStore.setUserContext(memoryUserId, tag.key, tag.value);
  }
  log.info('Memory tags processed', { agentId, userId, tagCount: tags.length });
}

// Use cleanText (with tags removed) as the response
return { text: cleanText, sessionId, durationMs };
```

---

## `/remember` and `/forget` Commands

### Where: `message-handler.ts`

Add command handling in `handleMessage()`, alongside existing `/help`, `/new`, `/agents` commands.

### In `MessageRouter.parseCommand()`

Extend the command parser to recognize:

```typescript
// /remember <key> <value>
if (text.startsWith('/remember ')) {
  const rest = text.slice('/remember '.length).trim();
  const spaceIdx = rest.indexOf(' ');
  if (spaceIdx > 0) {
    return {
      type: 'remember',
      key: rest.slice(0, spaceIdx),
      text: rest.slice(spaceIdx + 1),
    };
  }
}

// /forget
if (text === '/forget' || text === '/forget all') {
  return { type: 'forget' };
}
```

### In `MessageHandler.handleMessage()`

```typescript
if (cmd.type === 'remember') {
  const agentId = this.router.route(msg);
  const agentConfig = this.claudeClient.getAgentConfig(agentId);
  if (agentConfig?.memory?.enabled) {
    const memoryStore = this.getMemoryStore(agentId);
    memoryStore.setUserContext(`${msg.platform}:${msg.userId}`, cmd.key, cmd.text);
    await adapter.sendReply(msg, `Remembered: **${cmd.key}** = ${cmd.text}`).catch(() => {});
  } else {
    await adapter.sendReply(msg, 'Memory is not enabled for this agent.').catch(() => {});
  }
  return;
}

if (cmd.type === 'forget') {
  const agentId = this.router.route(msg);
  const agentConfig = this.claudeClient.getAgentConfig(agentId);
  if (agentConfig?.memory?.enabled) {
    const memoryStore = this.getMemoryStore(agentId);
    memoryStore.clearUserMemory(`${msg.platform}:${msg.userId}`);
    await adapter.sendReply(msg, 'Your personal memory has been cleared.').catch(() => {});
  } else {
    await adapter.sendReply(msg, 'Memory is not enabled for this agent.').catch(() => {});
  }
  return;
}
```

---

## MemoryStore Instance Management

The `ClaudeClient` (or `MessageHandler`) needs access to `MemoryStore` instances. Add to `ClaudeClient`:

```typescript
private readonly memoryStores = new Map<string, MemoryStore>();

getMemoryStore(agentId: string): MemoryStore {
  let store = this.memoryStores.get(agentId);
  if (!store) {
    const agentDir = this.resolveAgentDir(this.agents.get(agentId)!);
    store = new MemoryStore(agentDir);
    this.memoryStores.set(agentId, store);
  }
  return store;
}
```

---

## Memory Lifecycle Summary

| Event | Agent Memory | User Memory |
|---|---|---|
| Query success | No update | Update stats, recentTopics, lastActiveAt |
| Query timeout | Add failure record | No update |
| Circuit breaker open | Add failure record | No update |
| Agent output has `<memory>` tag | No update | Write context entry |
| User sends `/remember key value` | No update | Write context entry |
| User sends `/forget` | No update | Delete user file |
| Admin API call | Read/write | Read/write |
| Agent config reload | Preserved (not cleared) | Preserved |
| Memory file > 50KB | Auto-trim oldest entries | Auto-trim oldest entries |

---

## config.yaml Extension

```yaml
name: ops-assistant
model: us.anthropic.claude-sonnet-4-6-v1
# ...existing fields...

memory:
  enabled: true
  user_context_max_chars: 500
  agent_notes_max_chars: 1500
```

Parsing in `agent-loader.ts` (similar approach to guardrails parsing):

```typescript
// Parse memory config from raw YAML
const memoryEnabled = values.memory_enabled || values['memory.enabled'];
if (memoryEnabled === 'true') {
  config.memory = {
    enabled: true,
    userContextMaxChars: parseInt(values.memory_user_context_max_chars || '500', 10),
    agentNotesMaxChars: parseInt(values.memory_agent_notes_max_chars || '1500', 10),
  };
}
```

Alternative: Use the same nested-YAML parsing approach designed for guardrails.

---

## Edge Cases

1. **Memory disabled**: All memory operations are no-ops when `memory.enabled` is false or undefined.
2. **Corrupt JSON file**: `readJsonFile` returns the default value on parse error. The corrupt file will be overwritten on next write.
3. **First-time user**: Default empty `UserMemory` is returned. No context is injected (formatUserContext returns null).
4. **Concurrent agent memory writes**: Last-write-wins with atomic rename. Lost counter increments are acceptable.
5. **Very long `<memory>` tag values**: Truncated to 500 chars per value during parsing.
6. **Agent directory moved/renamed**: Memory files stay in the old `.memory/` directory. Admin must manually migrate if needed.
7. **Disk full**: `writeJsonFile` will throw. The error is caught by callers and logged. The query still completes (memory write failure is non-fatal).
