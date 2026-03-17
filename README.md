# ClaudeClaw

Enterprise AI Agent Delivery Platform powered by Claude Code + Amazon Bedrock.

ClaudeClaw lets you deploy multiple AI agents, each with their own identity, tools, knowledge base, and skills, and connect them to chat platforms like Feishu/Lark.

## Architecture

```
                    +------------------+
  Feishu/Lark  ---->|                  |
  Slack (soon) ---->|    Gateway       |----> Router ----> MessageHandler
  Admin API   ----->|  (HTTP server)   |                        |
                    +------------------+                        v
                                                        +---------------+
                                                        | ClaudeClient  |
                                                        | (CLI wrapper) |
                                                        +-------+-------+
                                                                |
                                                    spawns `claude` CLI
                                                    via Amazon Bedrock
                                                                |
                                                        +-------v-------+
                                                        |  Agent WorkDir |
                                                        |  CLAUDE.md     |
                                                        |  knowledge/    |
                                                        |  skills/       |
                                                        +---------------+
```

**Packages:**
- `@claw/shared` - Types, logger, config loader
- `@claw/runtime` - Claude Code CLI wrapper, agent loader, session management
- `@claw/gateway` - HTTP server, Feishu adapter, message routing

## Quick Start

### Prerequisites
- Node.js >= 20
- pnpm
- AWS credentials configured (for Bedrock)
- Claude Code CLI installed (`npm install -g @anthropic-ai/claude-code`)

### Local Development

```bash
# 1. Install dependencies
pnpm install

# 2. Copy and configure environment
cp .env.example .env
# Edit .env with your credentials (Feishu/Slack/Teams, etc.)

# 3. Build all packages (shared -> runtime -> gateway)
pnpm build

# 4. Start the server (must run from project root so agents/ directory is found)
node packages/gateway/dist/index.js
```

The server starts on `http://localhost:3978` (configurable via `PORT` env var).

> **Note:** `pnpm start` runs inside the gateway package directory, which causes `agents/` to not be found. Always start with `node packages/gateway/dist/index.js` from the project root, or use the Feishu WebSocket mode below.

#### Verify it works

```bash
# Health check
curl http://localhost:3978/health

# Chat with an agent (no IM adapter needed)
curl -X POST http://localhost:3978/admin/api/chat \
  -H "Content-Type: application/json" \
  -d '{"agentId": "sa-assistant", "message": "hello", "userId": "test"}'
```

#### Feishu WebSocket Mode (no public URL needed)

For local development with Feishu, use WebSocket mode to avoid ngrok or public endpoints:

```bash
FEISHU_MODE=ws FEISHU_APP_ID=xxx FEISHU_APP_SECRET=xxx node packages/gateway/dist/index.js
```

### With Docker

```bash
cp .env.example .env
# Edit .env

docker compose up --build
```

## Creating a New Agent

1. Copy a template:
   ```bash
   cp -r agents/_templates/ops-assistant agents/my-new-agent
   ```

2. Edit `agents/my-new-agent/config.yaml`:
   ```yaml
   name: my-new-agent
   model: us.anthropic.claude-sonnet-4-6-v1
   allowed_tools: "Bash(git*:deny),Read,Glob,Grep"
   timeout_ms: "300000"
   max_turns: "20"
   ```

3. Customize `agents/my-new-agent/CLAUDE.md` with the agent's identity and instructions.

4. Add knowledge files to `agents/my-new-agent/knowledge/`.

5. Add skill guides to `agents/my-new-agent/skills/`.

6. Restart the server. The agent is auto-discovered from the `agents/` directory.

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Health check with agent and channel info |
| POST | `/api/messages/feishu` | Feishu webhook endpoint |
| POST | `/admin/api/chat` | Direct chat for testing |

### Admin Chat Example

```bash
curl -X POST http://localhost:3978/admin/api/chat \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_ADMIN_API_KEY" \
  -d '{"agentId": "ops-assistant", "message": "List all EKS clusters", "userId": "test"}'
```

## Configuration

All configuration is via environment variables (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `CLAW_MODE` | `local` | `local` or `aws` |
| `PORT` | `3978` | HTTP server port |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `ANTHROPIC_MODEL` | `us.anthropic.claude-sonnet-4-6-v1` | Default Bedrock model |
| `CLAUDE_CODE_USE_BEDROCK` | `1` | Use Bedrock backend |
| `FEISHU_APP_ID` | | Feishu app ID |
| `FEISHU_APP_SECRET` | | Feishu app secret |
| `FEISHU_VERIFICATION_TOKEN` | | Feishu webhook verification |
| `ADMIN_API_KEY` | | Admin API bearer token |
