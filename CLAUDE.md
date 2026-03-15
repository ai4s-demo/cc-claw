# ClaudeClaw - Development Instructions

## Project Overview

Enterprise AI Agent Delivery Platform. Agents are defined by configuration packages (CLAUDE.md + knowledge/ + skills/ + config.yaml), powered by Claude Code CLI + Amazon Bedrock, delivered via enterprise IM channels (Feishu, Slack, Teams).

## Architecture & Dependency Direction

Strict unidirectional dependency. Never import against this direction:

```
@claw/shared  (types, config, logger - NO upstream dependencies)
     ^
     |
@claw/runtime (Claude CLI wrapper, agent loader, session management - depends on shared only)
     ^
     |
@claw/gateway (HTTP server, platform adapters, message routing - depends on shared + runtime)

@claw/admin   (React SPA - standalone, calls gateway HTTP APIs)
```

**Rules:**
- `shared` must NEVER import from `runtime`, `gateway`, or `admin`
- `runtime` must NEVER import from `gateway` or `admin`
- `gateway` must NEVER import from `admin`
- All cross-package imports use the package name (e.g. `import { Logger } from '@claw/shared'`)

## Development Commands

```bash
pnpm install          # Install all dependencies
pnpm build            # Build all packages (shared -> runtime -> gateway)
pnpm test             # Run all unit tests (Jest)
pnpm lint             # Run ESLint with architecture checks
pnpm dev              # Start gateway in watch mode
```

### Local Development with Feishu WebSocket

For local development, use Feishu's WebSocket mode to avoid needing a public webhook URL:

```bash
FEISHU_MODE=ws FEISHU_APP_ID=xxx FEISHU_APP_SECRET=xxx pnpm dev
```

This connects to Feishu's long-connection (长连接) API via WebSocket instead of HTTP webhooks. The WebSocket adapter automatically handles reconnection, heartbeat, and event parsing.

## Key Conventions

- **Language**: TypeScript (strict mode), Node.js >= 20
- **Package manager**: pnpm with workspace
- **Test framework**: Jest with ts-jest, tests in `packages/*/__tests__/`
- **Agent configs**: `agents/` directory, each subdirectory is an agent package
- **Templates**: `agents/_templates/` contains starter templates

## Agent Package Structure

```
agents/{agent-name}/
  config.yaml    # Runtime config (model, timeout, allowed_tools, max_turns, guardrails, memory)
  CLAUDE.md      # Agent identity, rules, capabilities
  knowledge/     # Domain knowledge files (.md) with optional front-matter metadata
  skills/        # Skill instructions (.md)
  scripts/       # Executable scripts (.sh/.py)
  tools/         # Agent-private tool definitions (.yaml → auto-generated MCP servers)
  mcp.json       # MCP plugin configuration (optional)
  .memory/       # Auto-managed persistent memory (do not edit manually)
    agent-memory.json     # Agent-level shared memory (failures, patterns)
    users/{userId}.json   # Per-user personal memory (preferences, context, stats)

tools/               # Platform shared tools (referenced via shared_tools in config.yaml)
  aws-pricing.yaml   # Shared tool example
```

### Shared Tools (in config.yaml)

Agents can reference platform-level shared tools from the `tools/` directory:

```yaml
shared_tools:
  - aws-pricing
  - github-api
```

Agent-private tools in `agents/{agent}/tools/` take priority over shared tools with the same name.

### Knowledge File Front-Matter

Knowledge files support YAML front-matter for tiered context injection:

```markdown
---
tier: 1          # 1=inject summary into CLAUDE.md, 2=list filename only, 3=hidden
summary: "One-line description of this knowledge file"
keywords: ["eks", "kubernetes", "scaling"]
---
```

Total context budget is 8000 chars; files exceeding budget are automatically downgraded.

### Guardrails Config (in config.yaml)

```yaml
guardrails:
  output_must_contain:
    - pattern: "```"
      message: "Response should include code blocks"
  output_must_not_contain:
    - pattern: "DROP TABLE|DELETE FROM|rm -rf /"
      message: "Destructive operations detected"
  max_response_length: 8000
  on_violation: warn    # warn | block | retry
```

### Memory Config (in config.yaml)

```yaml
memory:
  enabled: true
  user_context_max_chars: 500
  agent_notes_max_chars: 1500
```

User commands: `/remember <key> <value>`, `/forget` (clears personal memory).
Agent can self-memorize via `<memory key="...">value</memory>` tags in output.

## Common Mistakes to Avoid

- Do not add new dependencies to `@claw/shared` without strong justification - it is the foundation layer
- Do not bypass the platform adapter interface (`PlatformAdapter`) when adding new chat platforms
- Do not store secrets in code or config files - use environment variables or AWS Secrets Manager
- Do not skip the `AgentConfig` type when loading agent configuration - always go through `agent-loader.ts`
- When modifying `types.ts`, check all downstream consumers (`runtime` and `gateway`) for breakage
- Run `pnpm test` before committing to catch regressions early

## Harness Engineering Features

ClaudeClaw provides runtime harness capabilities for deployed agents:

| Feature | Description | Key Files |
|---------|-------------|-----------|
| Tiered Context | Knowledge files with front-matter metadata (tier 1/2/3), 8000 char budget | `claudemd-builder.ts`, `agent-loader.ts` |
| Guardrails | Output pattern matching (must/must-not contain), violation actions (warn/block/retry) | `message-handler.ts`, `agent-loader.ts` |
| Cross-session Memory | Agent-level shared memory + per-user personal memory, auto failure recording | `memory-store.ts`, `claude-client.ts` |
| Feedback Loop | Auto-detect timeouts, circuit breaker, guardrail violations, repeated queries → agent memory | `message-handler.ts`, `claudemd-builder.ts` |
| Tool Registry | Platform shared tools (`tools/`), agent-private tools, shared_tools config | `tool-registry.ts`, `tool-templates/manager.ts` |
| Agent Builder | Multi-stage AI-driven agent generation (analyze→design→tools→configure→knowledge→review→deploy) | `agent-builder.ts`, `agent-builder-prompts.ts` |

### Message Flow (with Harness)

```
Input  → sanitize → rate limit → token budget → circuit breaker → inject user context
       → build CLAUDE.md (tiered knowledge + operational notes)
       → claude CLI query → parse <memory> tags
Output → filter secrets → guardrail check → send reply → update user stats
```

## File Navigation

- Entry point: `packages/gateway/src/index.ts`
- Types: `packages/shared/src/types.ts`
- Config: `packages/shared/src/config.ts`
- Claude CLI wrapper: `packages/runtime/src/claude-client.ts`
- Agent loading: `packages/runtime/src/agent-loader.ts`
- CLAUDE.md assembly: `packages/runtime/src/claudemd-builder.ts`
- Memory store: `packages/runtime/src/memory-store.ts`
- Guardrail check: `packages/runtime/src/guardrails.ts` (exported via `checkGuardrails`)
- Message flow: `packages/gateway/src/message-handler.ts`
- Platform adapters: `packages/gateway/src/adapters/`
- Admin API: `packages/gateway/src/admin-api.ts`
- Tool registry: `packages/runtime/src/tool-registry.ts`
- Agent builder: `packages/runtime/src/agent-builder.ts`
- Builder prompts: `packages/runtime/src/agent-builder-prompts.ts`
- Shared tools: `tools/`
