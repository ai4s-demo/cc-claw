# Design Review: Harness Engineering Phase 1

**Reviewer**: design-verifier
**Date**: 2026-03-13
**Status**: APPROVED WITH NOTES

All four designs are well-structured, respect the architecture, and are ready for implementation with the issues noted below.

---

## 1. Tiered Context Architecture (tiered-context.md)

**Verdict**: APPROVED

### Strengths
- Dependency direction preserved: types in `@claw/shared`, logic in `@claw/runtime`, no gateway changes.
- Backward compatible: files without front-matter default to tier 2, matching current behavior.
- Budget algorithm is clear and deterministic (alphabetical sort ensures reproducible output).
- `buildClaudeMd` signature change is backward compatible (optional third parameter).

### Issues

**[MINOR] Front-matter parser does not handle multi-line keywords correctly.**
The `parseFrontMatter` function parses YAML by splitting on `\n` and processing each line with `indexOf(':')`. The keywords array `["eks", "kubernetes"]` is on a single line so this works, but if someone writes multi-line YAML arrays the parser will fail silently. This is acceptable since the design documents this constraint, but a comment in the code would help.

**[MINOR] `parseFrontMatter` export direction.**
The design says `agent-loader.ts` imports `parseFrontMatter` from `claudemd-builder.ts`. Both are in `@claw/runtime`, so no dependency violation. However, `agent-loader.ts` is the config loading layer and `claudemd-builder.ts` is the assembly layer. Consider whether `parseFrontMatter` belongs in a small utility or stays in `claudemd-builder.ts` with a clear export. Either way, this is a style preference, not a blocker.

**[NOTE] Interaction with cross-session memory design.**
Both this design and cross-session-memory modify `buildClaudeMd`. The tiered context adds a `knowledgeFiles` parameter; the memory design adds operational notes as step 4. These are additive and non-conflicting -- the function signature should accept both:
```typescript
export function buildClaudeMd(
  agentDir: string,
  workDir: string,
  knowledgeFiles?: KnowledgeFileMeta[],
  agentNotesMaxChars?: number,
): void
```
Or use an options object to keep the signature clean as more parameters accumulate. The implementer should coordinate.

---

## 2. Agent Guardrails System (guardrails.md)

**Verdict**: APPROVED

### Strengths
- Clean separation: types in `@claw/shared`, checker logic in `@claw/runtime`, enforcement in `@claw/gateway`.
- `guardrail-checker.ts` is a pure function (no side effects), easy to test.
- Streaming path correctly degrades `retry` to `warn` since the response is already partially sent.
- Edge cases are well-documented (invalid regex, empty arrays, retry loop prevention).

### Issues

**[MEDIUM] `parseGuardrails` YAML parser is fragile with the `- pattern:` prefix notation.**
The parser uses `trimmed.startsWith('- pattern:')` to detect new pattern entries. This works for the documented format but will break if:
- The pattern value contains a colon (e.g., `- pattern: "http://example.com"`)
- The `extractQuotedValue` function splits on the first colon after the key, so `pattern: "http://example.com"` would extract `"http` as the value.

The `extractQuotedValue` function splits via `line.slice(idx + key.length + 1)`, which should work correctly for quoted values since it takes everything after `pattern:` and then strips quotes. However, for **unquoted** values containing colons, it would only take up to the trim. Actually, re-reading: it takes everything after `key:` and trims, then strips quotes. So `pattern: DROP TABLE|DELETE FROM` would correctly get `DROP TABLE|DELETE FROM`. The issue only arises for `- pattern:` lines where the format is `- pattern: "value"` -- the `-` prefix is part of the trimmed line, and `extractQuotedValue` looks for `pattern:` inside `- pattern: "value"`, finds it at index 2, and extracts correctly.

**Revised assessment**: The parser is correct for the documented format. Still fragile for edge cases, but acceptable for a config file parser that the platform operator controls.

**[MINOR] `getAgentConfig` method added to ClaudeClient.**
The design proposes adding `getAgentConfig(agentId)` to `ClaudeClient`. This exposes the internal `agents` map. The existing code already has `getAgentWorkDir(agentId)` (line 172 of `claude-client.ts`) which does essentially the same thing. This is fine as a pattern -- just note that `MessageHandler` will now depend on `ClaudeClient` for both query execution and config access.

**[MINOR] `must_contain` semantics could surprise users.**
The design specifies `must_contain` as an OR condition (at least one pattern must match). This is documented and reasonable, but the config.yaml example lists two patterns under `output_must_contain` which reads like "output must contain both". Consider adding a YAML comment in the example config clarifying the OR semantics.

**[NOTE] `AuditEntry` extension.**
The design adds optional `guardrailViolations?: GuardrailViolation[]` to `AuditEntry`. This is backward compatible. Existing audit log consumers will simply not see this field until guardrails are enabled.

---

## 3. Cross-Session Memory System (cross-session-memory.md)

**Verdict**: APPROVED

### Strengths
- Dual-layer architecture (agent-level + user-level) with clear separation of concerns.
- Atomic writes via temp-file-then-rename for POSIX safety.
- Concurrency model is pragmatic: last-write-wins with acceptable data loss (counter increments).
- `<memory>` tag parsing removes tags from output, so users never see them.
- File size enforcement (50KB limit) with automatic trimming.

### Issues

**[MEDIUM] Memory config parsing in `agent-loader.ts` is inconsistent with guardrails approach.**
The guardrails design introduces a `parseGuardrails(rawYaml)` function for nested YAML. The memory design suggests either using flat keys (`memory_enabled`, `memory.enabled`) with `parseSimpleYaml`, or "the same nested-YAML parsing approach designed for guardrails." The implementation should use a consistent approach. Since both guardrails and memory use nested YAML in `config.yaml`, I recommend a single unified nested-block parser, or at minimum the same parsing pattern.

**[MEDIUM] `MessageHandler` needs `getMemoryStore` access.**
The `/remember` and `/forget` command handling in `message-handler.ts` calls `this.getMemoryStore(agentId)`, but `MemoryStore` instances are managed by `ClaudeClient`. The design shows `this.claudeClient.getMemoryStore(agentId)` in `recordFailureToMemory` (feedback-loop.md) but `this.getMemoryStore(agentId)` in the command handlers. These should be consistent -- always go through `this.claudeClient.getMemoryStore(agentId)`.

**[MINOR] `ParsedCommand` type needs extension.**
The `/remember` command handler references `cmd.key` and `cmd.text`, but the current `ParsedCommand` interface in `router.ts` (line 22) only has `type`, `agentId?`, and `text`. New command types (`remember`, `forget`) and a `key` field need to be added to `ParsedCommand`. This is a straightforward change but should be noted as a required modification to `@claw/gateway`.

**[MINOR] User ID format in memory.**
Memory files use `platform:userId` as the composite key (e.g., `feishu:ou_abc123`). The filesystem sanitization replaces `:` with `__`. The `SessionManager` uses the same `platform:userId:agentId` key format. This is consistent. However, memory files are per-agent (stored in `agents/{name}/.memory/users/`), so the agentId is implicit from the directory. Good.

**[NOTE] `buildOperationalNotes` reads the file directly.**
The `buildOperationalNotes` function in `claudemd-builder.ts` reads `agent-memory.json` directly from disk rather than going through `MemoryStore`. This avoids adding a `MemoryStore` dependency to the builder, which is correct since `claudemd-builder.ts` should remain a simple assembly utility. The trade-off is that it bypasses any future caching in `MemoryStore`, but this is acceptable.

---

## 4. Failure-Driven Feedback Loop (feedback-loop.md)

**Verdict**: APPROVED

### Strengths
- No new files needed -- all logic integrates into existing `message-handler.ts`.
- All memory writes are non-blocking (try-catch wrapped), ensuring the main query flow is never disrupted.
- Deduplication via `classifyQuery` + `addFailure` pattern matching is pragmatic.
- `recentQueries` cleanup hooks into existing session cleanup interval.
- Clear integration table mapping triggers to code locations.

### Issues

**[MINOR] `classifyQuery` is English-biased.**
The keyword matching in `classifyQuery` uses English terms (`cost`, `billing`, `eks`, etc.). Since ClaudeClaw serves Chinese-speaking users (evidenced by the Chinese text in router.ts and HARNESS_ENGINEERING.md), queries in Chinese will always classify as "general". This reduces deduplication effectiveness for non-English queries. For now this is acceptable, but a note for future improvement.

**[MINOR] `recentQueries` map is per-process, not per-agent.**
The `recentQueries` map key is `userId:agentId`, which correctly scopes to a specific user-agent pair. However, if the process restarts, all recent query history is lost. This is fine -- it's a best-effort detection mechanism, not a critical feature.

**[NOTE] Interaction with guardrails design.**
Trigger 3 (guardrail violation) depends on the guardrails feature being implemented first. The feedback loop code should handle the case where guardrails are not configured (the `recordFailureToMemory` call is inside the `if (!guardrailResult.passed)` block which is itself inside `if (agentConfig?.guardrails)`, so this is already safe).

**[NOTE] `isSimilarQuery` Chinese support.**
The regex `[^a-z0-9\u4e00-\u9fff\s]` correctly includes CJK Unified Ideographs range, which covers most Chinese characters. The `w.length > 2` filter works for English but may over-filter short Chinese words. Single Chinese characters can be meaningful. However, for the purpose of similarity detection (50% overlap), this approximation is reasonable.

---

## Cross-Design Consistency Check

### Dependency Direction
All four designs respect `shared -> runtime -> gateway`:
- New types (`KnowledgeFileMeta`, `GuardrailConfig`, `AgentMemory`, `UserMemory`) go in `@claw/shared/types.ts`
- New logic files (`guardrail-checker.ts`, `memory-store.ts`) go in `@claw/runtime`
- Integration/enforcement goes in `@claw/gateway/message-handler.ts`

**PASS**

### AgentConfig Extensions
Three designs extend `AgentConfig` with optional fields:
- `knowledgeFiles?: KnowledgeFileMeta[]` (tiered context)
- `guardrails?: GuardrailConfig` (guardrails)
- `memory?: { enabled, userContextMaxChars, agentNotesMaxChars }` (memory)

All are optional, so old configs without these fields continue to work.

**PASS**

### CLAUDE.md Assembly Conflicts
Two designs modify `buildClaudeMd` in `claudemd-builder.ts`:
- Tiered context: replaces `buildKnowledgeSection` with tiered version
- Memory: adds step 4 (operational notes section)

These are additive. The tiered context changes the knowledge section, while memory appends a new `## Known Issues` section after skills. No conflict, but the implementer should coordinate the function signature (consider an options object).

**PASS** (with coordination note)

### message-handler.ts Modification Count
All four designs modify `message-handler.ts`:
1. Guardrails: inserts check between `filterOutput` and `sendReply`
2. Memory: adds `/remember` and `/forget` command handling, post-query stats update
3. Feedback loop: adds failure recording at 4 trigger points, adds `recentQueries` map

The modifications are at different locations in the pipeline and do not conflict. The implementation order should be: guardrails first (since feedback loop's trigger 3 depends on it), then memory, then feedback loop.

**PASS** (with implementation order note)

### ClaudeClient API Surface
Two designs add methods to `ClaudeClient`:
- Guardrails: `getAgentConfig(agentId): AgentConfig | undefined`
- Memory: `getMemoryStore(agentId): MemoryStore`

Both expose internal state to `MessageHandler`. This is a pragmatic approach given that `MessageHandler` already depends heavily on `ClaudeClient`.

**PASS**

### Backward Compatibility
- Agents without front-matter in knowledge files: default to tier 2 (current behavior). **PASS**
- Agents without guardrails in config.yaml: no guardrail check. **PASS**
- Agents without memory config: all memory operations are no-ops. **PASS**
- Agents without failures: no Known Issues section in CLAUDE.md. **PASS**

**Overall backward compatibility: PASS**

---

## Recommended Implementation Order

1. **Tiered Context** (task #5) -- standalone, no dependencies on other features
2. **Guardrails** (task #6) -- standalone, needed by feedback loop
3. **Cross-Session Memory** (task #10) -- provides MemoryStore needed by feedback loop
4. **Feedback Loop** (task #7) -- depends on both guardrails and memory

---

## Summary

| Design | Verdict | Critical Issues | Minor Issues |
|--------|---------|----------------|--------------|
| Tiered Context | APPROVED | 0 | 2 |
| Guardrails | APPROVED | 0 | 3 |
| Cross-Session Memory | APPROVED | 0 | 4 |
| Feedback Loop | APPROVED | 0 | 3 |

**Overall Verdict: APPROVED** -- All designs are architecturally sound, backward compatible, and ready for implementation. The MEDIUM-severity notes above are recommendations for the implementer, not blockers.
