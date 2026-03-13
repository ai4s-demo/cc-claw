# P2 Design Review: Output Validation & Agent Orchestration

**Review Date:** 2026-03-13
**Reviewer:** Design Verifier
**Status:** APPROVED WITH MINOR RECOMMENDATIONS

## Executive Summary

Both P2 designs have been reviewed for consistency with existing types, architecture compliance, backward compatibility, and implementation feasibility. The designs are well-structured and pragmatic, following ClaudeClaw's architecture constraints. Both designs are **APPROVED** for implementation with minor recommendations detailed below.

**Key Findings:**
- ✅ Architecture compliance verified (shared → runtime → gateway direction)
- ✅ Type consistency with `packages/shared/src/types.ts` confirmed
- ✅ Backward compatibility with existing Slack/Teams adapters maintained
- ✅ No circular dependencies introduced
- ⚠️ Minor recommendations for enhanced robustness

---

## 1. Output Validation Design Review

### 1.1 Architecture Compliance ✅

**Dependency Direction:** Correct
- New types in `@claw/shared` (foundation layer)
- Validation logic in `@claw/runtime` (guardrail-checker.ts)
- Integration in `@claw/gateway` (message-handler.ts, server.ts, adapters)
- No reverse dependencies detected

**Package Boundaries:** Correct
- `FeedbackAction`, `FeedbackEntry`, `OutputSchema` types belong in shared
- Schema validation function in runtime follows existing guardrail pattern
- Adapter extensions follow the optional method pattern (`sendFeedbackCard?()`)

### 1.2 Type Consistency ✅

**Verified Against `packages/shared/src/types.ts`:**

1. **`PlatformAdapter` Extension** - CONSISTENT
   - Uses optional methods pattern (`sendFeedbackCard?()`, `parseFeedbackAction?()`)
   - Follows existing `updateReply?()` pattern
   - Method signatures align with existing adapter interface conventions

2. **`AgentMemory` Extension** - CONSISTENT
   - Adds optional `feedback?: FeedbackEntry[]` field
   - Follows existing pattern of optional features (like `patterns`)
   - Design correctly limits to 30 entries (similar to 50 failures, 20 context entries)

3. **`AgentConfig` Extension** - CONSISTENT
   - Adds optional `outputSchema?: OutputSchemaConfig`
   - Consistent with existing optional fields (`guardrails?`, `memory?`)
   - Follows existing config parsing pattern in agent-loader.ts

4. **New Types** - WELL-DESIGNED
   - `FeedbackAction` captures necessary context (query, response, sentiment, user/agent IDs)
   - `OutputSchema` is a pragmatic JSON Schema subset (no external dependencies)
   - `SchemaValidationResult` follows existing validation result pattern

### 1.3 Implementation Plan ✅

**Affected Files Analysis:**

| File | Change Type | Risk Level | Notes |
|------|-------------|------------|-------|
| `packages/shared/src/types.ts` | Additive (3 new types, 3 extensions) | Low | No breaking changes |
| `packages/runtime/src/memory-store.ts` | Additive (`addFeedback()` method) | Low | Follows existing patterns |
| `packages/runtime/src/guardrail-checker.ts` | Additive (`validateSchema()` function) | Low | Self-contained validation |
| `packages/runtime/src/agent-loader.ts` | Additive (`loadOutputSchema()`) | Low | Follows existing config parsing |
| `packages/gateway/src/adapters/feishu.ts` | Additive (2 methods) | Medium | Requires Feishu card API knowledge |
| `packages/gateway/src/adapters/slack.ts` | Additive (stubs) | Low | No-op implementations |
| `packages/gateway/src/adapters/teams.ts` | Additive (stubs) | Low | No-op implementations |
| `packages/gateway/src/message-handler.ts` | Integration (2 blocks) | Medium | Add after-reply feedback call, schema check |
| `packages/gateway/src/server.ts` | Additive (webhook route) | Medium | New `/internal/` pattern requires auth |

**Risk Assessment:** Low to Medium
- No modifications to existing code paths
- All changes are additive with backward compatibility
- Stubs for Slack/Teams prevent regression

### 1.4 Backward Compatibility ✅

**Existing Adapters:**
- ✅ Optional methods won't break Slack/Teams adapters
- ✅ Feishu adapter has existing card infrastructure (`sendAgentCard()`, `parseCardAction()`)
- ✅ Design correctly reuses `sendFeishuCard()` private helper pattern

**Agent Configs:**
- ✅ `outputSchema` is optional, existing agents work unchanged
- ✅ Memory feedback integration is transparent (no config changes needed)

### 1.5 Recommendations

**🟡 Minor Improvements:**

1. **Schema File Security** (Section 7, line 716)
   - Design mentions "schema files should be treated as trusted configuration"
   - **Recommendation:** Add validation to prevent schema files from referencing paths outside agent directory
   - **Location:** `packages/runtime/src/agent-loader.ts:357` (loadOutputSchema)
   ```typescript
   const schemaPath = path.resolve(agentDir, rawSchema);
   if (!schemaPath.startsWith(agentDir)) {
     throw new Error('Schema file must be within agent directory');
   }
   ```

2. **Feedback Storage Limits** (Section 1.4, line 106)
   - Design specifies max 30 feedback entries
   - **Recommendation:** Make limit configurable via memory config
   - **Rationale:** Different agents may want different retention policies
   ```yaml
   memory:
     enabled: true
     feedback_max_entries: 30  # Allow customization
   ```

3. **Schema Validation Error Context** (Section 2.5, line 402)
   - Validation errors show path like "root.status: expected string, got number"
   - **Recommendation:** Include actual value in error for debugging (truncate if long)
   ```typescript
   errors.push(`${path}: expected ${s.type}, got ${actualType} (value: ${JSON.stringify(value).substring(0, 50)})`);
   ```

4. **Feedback Card Retry Logic** (Section 1.5, line 135)
   - Design catches `sendFeedbackCard()` failure and logs warning
   - **Recommendation:** Add exponential backoff retry (1 attempt) for transient failures
   - **Rationale:** Feishu token refresh might cause temporary 401s

**✅ Strengths:**
- Zero external dependencies for schema validation (lightweight)
- Feedback stored locally (GDPR-friendly, 200 char truncation)
- Clear separation: feedback collection (gateway) vs. storage (runtime)
- Design anticipates future enhancements without over-engineering

---

## 2. Agent Orchestration Design Review

### 2.1 Architecture Compliance ✅

**Dependency Direction:** Correct
- New types in `@claw/shared` (`AvailableAgent`, `SubAgentQueryOptions`, `SubAgentQueryResult`)
- MCP server generation in `@claw/runtime` (agent-templates/generator.ts, manager.ts)
- Internal API in `@claw/gateway` (server.ts `/internal/agent-query`)
- No reverse dependencies

**Package Boundaries:** Correct
- Config parsing in runtime (agent-loader.ts)
- HTTP endpoint in gateway (server.ts)
- Clean separation between MCP generation (runtime) and sub-agent invocation (gateway)

### 2.2 Type Consistency ✅

**Verified Against `packages/shared/src/types.ts`:**

1. **`AgentConfig` Extension** - CONSISTENT
   - Adds optional `availableAgents?: AvailableAgent[]`
   - Follows existing pattern for optional features
   - Integrates cleanly with existing agent-loader.ts config parsing

2. **New Types** - WELL-DESIGNED
   - `AvailableAgent`: Simple `{id, description}` pair
   - `SubAgentQueryOptions`: Complete context for sub-agent invocation (userId, platform, timeouts)
   - `SubAgentQueryResult`: Includes metadata (duration, truncated flag) for observability

3. **Internal Token Pattern** - NEW BUT SOUND
   - Design introduces `CLAW_INTERNAL_TOKEN` for internal API auth
   - **Verification:** No existing internal auth pattern in codebase
   - **Assessment:** Appropriate for intra-service communication

### 2.3 Implementation Plan ✅

**Affected Files Analysis:**

| File | Change Type | Risk Level | Notes |
|------|-------------|------------|-------|
| `packages/shared/src/types.ts` | Additive (3 new types, 1 extension) | Low | No breaking changes |
| `packages/runtime/src/agent-loader.ts` | Additive (parse `available_agents`) | Low | Follows existing YAML parsing |
| `packages/runtime/src/agent-templates/generator.ts` | New file | Medium | Generate Node.js MCP server |
| `packages/runtime/src/agent-templates/manager.ts` | New file | Medium | Similar to existing ToolTemplateManager |
| `packages/runtime/src/claude-client.ts` | Integration (deploy before spawn) | Medium | Add pre-query hook for agent tools |
| `packages/gateway/src/server.ts` | Additive (new route) | High | `/internal/agent-query` with auth |
| `packages/gateway/src/index.ts` | Integration (token generation) | Low | Generate/store internal token on startup |

**Risk Assessment:** Medium
- New internal API endpoint requires careful auth implementation
- MCP server generation is new pattern (but follows tool-templates precedent)
- Sub-agent invocation reuses existing `ClaudeClient.query()` (low risk)

### 2.4 Backward Compatibility ✅

**Existing Agents:**
- ✅ `available_agents` is optional, existing agents work unchanged
- ✅ Agents without `Agent(*)` in `allowed_tools` won't trigger orchestration
- ✅ No changes to normal query flow for non-orchestrator agents

**Adapter Compatibility:**
- ✅ No adapter changes needed
- ✅ Sub-agent queries use existing `PlatformMessage` format
- ✅ Memory context inheritance works with existing MemoryStore

### 2.5 Security Review ✅

**Internal Token Isolation** (Section "Security Considerations")
- ✅ Token not exposed to external clients
- ✅ Token passed via env vars to MCP servers (not in CLAUDE.md)
- ✅ Design specifies token validation in `/internal/agent-query`

**Agent ID Validation** (Section 2.2, line 296-299)
- ✅ Design requires sub-agent IDs to match existing agents
- ✅ Validation in agent-loader.ts ensures no arbitrary agent invocation

**Timeout Enforcement** (Section "Context and Session Management")
- ✅ Sub-agent timeout = min(parent remaining, requested, sub-agent config)
- ✅ Prevents sub-agents from exceeding parent budget

**Result Truncation** (Section "Result Handling")
- ✅ Default 4000 chars prevents memory exhaustion
- ✅ Truncated flag alerts orchestrator to incomplete results

### 2.6 Recommendations

**🟡 Minor Improvements:**

1. **Internal Token Rotation** (Section "Security Considerations", line 320)
   - Design generates token once on startup
   - **Recommendation:** Add token rotation capability for production
   - **Implementation:** Store token with expiry, regenerate on gateway restart
   ```typescript
   // packages/gateway/src/index.ts
   const INTERNAL_TOKEN_TTL = 24 * 60 * 60 * 1000; // 24 hours
   setInterval(() => {
     process.env.CLAW_INTERNAL_TOKEN = crypto.randomUUID();
     log.info('Internal token rotated');
   }, INTERNAL_TOKEN_TTL);
   ```

2. **Sub-Agent Concurrency Limits** (Section "Performance Considerations", line 331)
   - Design states "Sub-agent queries count against agent concurrency limits"
   - **Recommendation:** Add explicit sub-agent concurrency limit separate from parent
   - **Rationale:** Prevent orchestrator from spawning 10 parallel sub-agents and exhausting resources
   ```yaml
   # In config.yaml for orchestrator agents
   max_sub_agent_concurrency: 3  # Default
   ```

3. **MCP Server Health Check** (Section "MCP Server Generation", line 87)
   - Generated MCP server makes HTTP call to `/internal/agent-query`
   - **Recommendation:** Add retry logic with exponential backoff for transient failures
   - **Location:** Generated MCP server handler
   ```typescript
   // In generated-tools/agent-orchestrator-mcp.js
   handler: async ({ message }) => {
     let retries = 2;
     while (retries >= 0) {
       try {
         const response = await fetch(...);
         if (response.ok) return await response.json();
       } catch (err) {
         if (retries === 0) throw err;
         await sleep(1000 * (3 - retries));
       }
       retries--;
     }
   }
   ```

4. **Sub-Agent Session Cleanup** (Section "Context and Session Management", line 183)
   - Design specifies fresh sessions for sub-agents
   - **Recommendation:** Add session TTL for sub-agent sessions to prevent accumulation
   - **Rationale:** Sub-agent sessions won't be resumed by users, can be cleaned up aggressively
   ```typescript
   // In SessionManager
   const SUB_AGENT_SESSION_TTL = 5 * 60 * 1000; // 5 minutes
   ```

5. **Result Metadata Format** (Section "Result Handling", line 218)
   - Design shows human-readable metadata format
   - **Recommendation:** Make metadata format configurable (human vs. structured JSON)
   - **Rationale:** Some orchestrators may prefer parsing JSON metadata
   ```typescript
   // In /internal/agent-query response
   {
     text: string,
     metadata: {
       durationMs: number,
       agentId: string,
       truncated: boolean,
       resultLength: number
     },
     formatted: string  // Human-readable version
   }
   ```

**✅ Strengths:**
- Clean separation: MCP generation (runtime) vs. invocation (gateway)
- Timeout budget inheritance prevents runaway orchestrations
- Session isolation prevents context pollution
- Result truncation prevents memory issues
- Reuses existing ClaudeClient.query() path (robust and tested)

---

## 3. Cross-Design Consistency Check ✅

### 3.1 Type Namespace Collision
- ✅ No type name conflicts between the two designs
- ✅ Both extend `AgentConfig` with different optional fields (no overlap)

### 3.2 Integration Points
- ✅ Both designs integrate at `message-handler.ts` (different stages)
  - Output validation: after agent reply, before sending to user
  - Agent orchestration: during agent query preparation
- ✅ No conflicts in message pipeline

### 3.3 Memory System Interaction
- ✅ Output validation writes to `AgentMemory.feedback[]`
- ✅ Agent orchestration reads from `UserMemory` for sub-agent context
- ✅ No conflicts in MemoryStore usage

### 3.4 Config File Format
- ✅ Both add new optional sections to `config.yaml`
  - Output validation: `output_schema`, `output_schema_on_violation`
  - Agent orchestration: `available_agents`
- ✅ No key conflicts

---

## 4. Implementation Order Recommendation

**Suggested Sequence:**
1. **Task #5:** Output validation types and schema parsing (runtime foundation)
2. **Task #4:** User feedback collection (gateway integration)
3. **Task #6:** Agent orchestration (runtime + gateway, can run in parallel with #4)
4. **Task #9:** Tests for both features
5. **Task #8:** Final code review

**Rationale:**
- Output validation has fewer moving parts, can be completed first
- Agent orchestration is independent, can start after types are in place
- Tests should cover both features after implementation

---

## 5. Circular Dependency Check ✅

**Verified:**
- ✅ No circular imports introduced
- ✅ Shared types remain dependency-free
- ✅ Runtime depends only on shared
- ✅ Gateway depends on shared + runtime (correct direction)
- ✅ Internal API in gateway calls back to runtime via `ClaudeClient.query()` (correct)

**Potential Concern (Resolved):**
- Agent orchestration's internal API calls `ClaudeClient.query()` from gateway
- **Verification:** `ClaudeClient` is in runtime, gateway already imports it - no new dependency
- **Conclusion:** No circular dependency introduced

---

## 6. Test Coverage Recommendations

### 6.1 Output Validation Tests

**Unit Tests (packages/runtime/__tests__/):**
- ✅ Design specifies comprehensive schema validation tests
- ✅ Design specifies memory feedback storage tests
- **Additional:** Test config parsing edge cases (invalid schema file path, malformed YAML)

**Integration Tests (packages/gateway/__tests__/):**
- ✅ Design specifies feedback flow tests (card send + callback)
- ✅ Design specifies schema validation integration
- **Additional:** Test interaction between guardrails and output schema (both fail)

### 6.2 Agent Orchestration Tests

**Unit Tests (packages/runtime/__tests__/):**
- Test `loadOutputSchema()` with inline and file-reference schemas
- Test `validateSchema()` with nested objects, arrays, enums
- Test MCP server generation output (verify generated script syntax)
- Test sub-agent config validation (missing agent IDs)

**Integration Tests (packages/gateway/__tests__/):**
- Test `/internal/agent-query` with valid/invalid tokens
- Test timeout inheritance (parent timeout exceeded)
- Test result truncation at 4000 chars
- Test sub-agent error handling (agent not found, timeout)

**E2E Tests:**
- Test orchestrator invoking 2 sub-agents in sequence
- Test sub-agent accessing user memory context
- Test feedback on orchestrator vs. sub-agent responses

---

## 7. Documentation Completeness ✅

**Output Validation Design:**
- ✅ Clear config examples (inline schema, file reference, violation actions)
- ✅ Affected files list comprehensive
- ✅ Security and privacy considerations addressed
- ✅ Future enhancements section present

**Agent Orchestration Design:**
- ✅ Clear MCP server generation pattern
- ✅ Example use cases (multi-stage analysis, domain routing)
- ✅ Performance considerations documented
- ✅ Security considerations thorough

**Missing (Both):**
- 🟡 Migration guide for existing agents (though both are opt-in, so impact is minimal)
- 🟡 Monitoring/observability recommendations (metrics to track)

---

## 8. Open Questions from Designs

### 8.1 Output Validation Open Questions (Section 9)

1. **Feedback card positioning:** Separate message (recommended)
   **Verifier Answer:** ✅ Agree with recommendation. Separate message allows:
   - User can scroll back to agent response without losing feedback button
   - Cleaner separation of concerns in adapter code

2. **Schema validation for streaming:** Should it apply?
   **Verifier Answer:** ✅ Yes, validate final streamed text. Add note to implementation:
   ```typescript
   // In handleStreamingQuery (if exists)
   if (agentConfig?.outputSchema) {
     validateSchema(finalStreamedText, agentConfig.outputSchema.schema);
   }
   ```

3. **Positive feedback in patterns[]:** Defer to post-P2?
   **Verifier Answer:** ✅ Agree. Defer. Rationale:
   - Positive feedback data needs aggregation/analysis before becoming "patterns"
   - Current design stores raw feedback, which is correct for P2 scope

### 8.2 Agent Orchestration (No explicit open questions)

**Implicit Question:** Should sub-agents share parent session?
**Verifier Answer:** ✅ Design correctly chooses isolation. Reasons:
- Prevents context pollution
- Keeps sub-agent tasks focused
- Parent can explicitly pass context via message parameter

---

## 9. Final Approval Checklist

### Output Validation Design
- [x] Types and interfaces reviewed for consistency with existing patterns
- [x] Memory integration does not exceed file size limits (50KB per agent-memory.json)
- [x] Schema validation is lightweight and does not introduce heavy dependencies
- [x] Feedback flow is non-blocking (failures are logged but do not interrupt message handling)
- [x] Affected files list is complete and accurate
- [x] Design follows ClaudeClaw architecture constraints (shared → runtime → gateway)

### Agent Orchestration Design
- [x] Types and interfaces reviewed for consistency with existing patterns
- [x] MCP server generation follows existing tool-templates pattern
- [x] Internal API authentication is secure and isolated
- [x] Timeout inheritance prevents runaway sub-agents
- [x] Result truncation prevents memory exhaustion
- [x] Affected files list is complete and accurate
- [x] Design follows ClaudeClaw architecture constraints (shared → runtime → gateway)

---

## 10. Verdict

**APPROVED FOR IMPLEMENTATION**

Both designs are well-architected, pragmatic, and ready for implementation. The minor recommendations above are optional enhancements that can be addressed during implementation or in future iterations.

**Recommended Next Steps:**
1. Implementers should read both designs thoroughly
2. Address minor recommendations during implementation (not blocking)
3. Follow the implementation order in Section 4
4. Write comprehensive tests per Section 6
5. Update CLAUDE.md with new config options after implementation

**Confidence Level:** High
**Risk Level:** Low to Medium (manageable with good testing)

---

**Review Completed:** 2026-03-13
**Reviewer Signature:** Design Verifier (P2 Harness Engineering Team)
