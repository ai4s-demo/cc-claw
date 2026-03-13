# AGENTS.md - Navigation Guide for AI Coding Agents

This file helps AI agents quickly orient themselves in the ClaudeClaw codebase.
Read CLAUDE.md first for development rules and architecture constraints.

## Layered Context (read in order as needed)

### Tier 1: Always Read
- `CLAUDE.md` - Architecture rules, dev commands, conventions
- This file (`AGENTS.md`) - Navigation and context map

### Tier 2: Read When Working on Specific Areas
- `packages/shared/src/types.ts` - All shared type definitions (including Guardrail, Memory types)
- `packages/shared/src/config.ts` - Configuration loading logic
- `packages/runtime/src/claude-client.ts` - Core Claude CLI integration + user context injection + memory tag parsing
- `packages/runtime/src/claudemd-builder.ts` - Tiered context assembly + operational notes injection
- `packages/runtime/src/memory-store.ts` - Cross-session memory (agent-level + user-level)
- `packages/runtime/src/agent-loader.ts` - Agent config + guardrails + memory config parsing
- `packages/gateway/src/index.ts` - Application entry point and wiring

### Tier 3: Deep Context (read only when needed)
- `PLAN.md` - Full project vision, phase plan, design decisions
- `docs/HARNESS_ENGINEERING.md` - Harness Engineering roadmap (P0/P1 done, P2 planned)
- `docs/designs/` - Detailed design docs for tiered context, guardrails, memory, feedback loop
- `docs/ENTERPRISE_ROADMAP.md` - Enterprise deployment roadmap
- `docs/NETWORK_ARCHITECTURE.md` - Network architecture details
- `agents/_templates/` - Agent template examples

## Module Responsibilities

| Package | Responsibility | Key Files |
|---------|---------------|-----------|
| `@claw/shared` | Types (incl. Guardrail, Memory), config, logger, auth | `types.ts`, `config.ts`, `logger.ts`, `auth.ts` |
| `@claw/runtime` | Claude CLI wrapper, agent loading, session mgmt, tiered context, memory store, guardrail checks | `claude-client.ts`, `agent-loader.ts`, `claudemd-builder.ts`, `memory-store.ts`, `session-manager.ts` |
| `@claw/gateway` | HTTP server, webhooks, adapters, message routing, guardrail enforcement, feedback loop, /remember & /forget | `server.ts`, `message-handler.ts`, `adapters/` |
| `@claw/admin` | React SPA for agent management and testing | `src/App.tsx` |

## Message Flow (with Harness Pipeline)

```
Webhook Request
  -> PlatformAdapter.handleWebhook()    (feishu.ts / slack.ts / teams.ts)
  -> MessageRouter.resolve()             (router.ts)
  -> MessageHandler.handleMessage()      (message-handler.ts)
     -> Parse slash commands (/help, /new, /remember, /forget)
     -> RateLimiter.check()              (rate-limiter.ts)
     -> sanitizeUserInput()              (input-sanitizer.ts)
     -> TokenTracker.checkBudget()       (token-tracker.ts)
     -> isCircuitOpen()                  (circuit breaker)
     -> checkForRepeatQuestion()         (feedback loop trigger)
  -> ClaudeClient.query()               (claude-client.ts)
     -> buildClaudeMd() with tiered knowledge + operational notes  (claudemd-builder.ts)
     -> inject user context from MemoryStore                       (memory-store.ts)
     -> spawn `claude` CLI subprocess
     -> parseMemoryTags() from output
  -> filterOutput()                      (output-filter.ts)
  -> checkGuardrails()                   (guardrail validation)
     -> on violation: warn / block / retry
  -> PlatformAdapter.sendReply()         (back to user)
  -> updateUserStats()                   (memory-store.ts)
  -> recordFailureToMemory() on errors   (feedback loop)
```

## Test Patterns

Tests live in `packages/*/__tests__/*.test.ts`. Run with:
```bash
pnpm test                        # All tests
pnpm test -- --testPathPattern=runtime  # Runtime package only
pnpm test -- --testPathPattern=gateway  # Gateway package only
```

## Architecture Constraint Violations

If ESLint reports `no-restricted-imports` errors:
- **shared importing runtime/gateway**: Move the needed code into shared, or restructure to avoid the dependency
- **runtime importing gateway**: Extract shared logic into shared package, or use dependency injection
- **gateway importing admin**: These packages should never share code; admin calls gateway via HTTP API
