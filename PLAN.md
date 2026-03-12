# ClaudeClaw - Project Plan

## Vision

**Enterprise AI Agent Delivery Platform**

用 CLAUDE.md + 知识文件 + MCP 配置定义 Agent，用 Claude Code CLI + Bedrock 作为 runtime，通过企业 IM 渠道交付给终端用户，部署在客户自己的 AWS 上。

### Core Philosophy: Configuration as Agent

Agent 不是代码，是配置包。业务专家用 Markdown + YAML 就能创建和维护 Agent，不需要写一行代码。

```
agents/{agent-name}/
  CLAUDE.md              # 身份、规则、能力边界
  knowledge/             # 领域知识文件（.md）
  skills/                # 技能指令（.md）
  scripts/               # 可执行脚本（.sh/.py）
  mcp.json               # MCP 插件配置
  config.yaml            # 运行时配置（模型、超时、allowed tools 等）
```

### Differentiation

| vs Anthropic Cowork | vs Nexus-AI |
|---------------------|-------------|
| Cowork = to C 个人文件助手 | Nexus-AI = 生成 agent 代码 |
| ClaudeClaw = to B 企业 Agent 交付 | ClaudeClaw = 配置即 Agent，零代码 |
| 运行在 Anthropic SaaS | 运行在客户 AWS（Bedrock） |
| 单一 Claude | 多 Agent 路由 + 领域定制 |

---

## Architecture

```
                         Enterprise IM Users
                    (Teams / Slack / Feishu / ...)
                               |
                          webhooks
                               |
                    +----------v-----------+
                    |   Channel Gateway    |
                    |   (HTTP Server)      |
                    |                      |
                    |  - Platform Adapters |
                    |  - Message Router    |
                    |  - Auth & Security   |
                    +----------+-----------+
                               |
                    +----------v-----------+
                    |   Agent Router       |
                    |                      |
                    |  channel + user      |
                    |    -> agent_id       |
                    |    -> session_id     |
                    +----------+-----------+
                               |
                    +----------v-----------+
                    |   Agent Runtime      |
                    |                      |
                    |  - CLAUDE.md Builder |
                    |  - Knowledge Loader  |
                    |  - MCP Plugin Mgr    |
                    |  - Session Manager   |
                    |  - Claude Code CLI   |
                    +----------+-----------+
                               |
                    +----------v-----------+
                    |   Amazon Bedrock     |
                    |   (Claude Models)    |
                    +-----------------------+
```

---

## Tech Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Language | TypeScript (Node.js) | 复用 OpsAgent 已验证的代码，Bot Framework SDK 是 TS |
| HTTP Server | Express | 轻量，OpsAgent 已验证 |
| AI Runtime | Claude Code CLI | 内置 tools + MCP + session resume |
| AI Provider | Amazon Bedrock | 企业级，IAM 认证，数据不出 VPC |
| Storage | EFS (knowledge) + DynamoDB (metadata) | EFS 存文件，DynamoDB 存配置和会话 |
| Admin UI | React SPA (Vite) | 比 OpsAgent 的单文件 HTML 更可维护 |
| IaC | AWS CDK | 复用 OpsAgent 的 CDK stack |
| Container | ECS Fargate | 复用 OpsAgent 的部署模式 |

---

## Project Structure

```
claude-code-claw/
├── packages/
│   ├── gateway/                  # Channel Gateway
│   │   ├── src/
│   │   │   ├── server.ts         # HTTP server, health check
│   │   │   ├── router.ts         # Message routing (channel -> agent)
│   │   │   └── adapters/         # Platform adapters
│   │   │       ├── types.ts      # Adapter interface
│   │   │       ├── teams.ts      # Microsoft Teams
│   │   │       ├── slack.ts      # Slack
│   │   │       ├── feishu.ts     # Feishu/Lark
│   │   │       └── webchat.ts    # WebChat (for admin UI testing)
│   │   └── package.json
│   │
│   ├── runtime/                  # Agent Runtime
│   │   ├── src/
│   │   │   ├── claude-client.ts  # Claude Code CLI wrapper
│   │   │   ├── agent-loader.ts   # Load agent config package
│   │   │   ├── claudemd-builder.ts  # Dynamic CLAUDE.md generation
│   │   │   ├── knowledge-loader.ts  # Knowledge file management
│   │   │   ├── mcp-loader.ts    # MCP plugin configuration
│   │   │   ├── session-manager.ts   # Session lifecycle
│   │   │   └── audit-logger.ts  # Query audit trail
│   │   └── package.json
│   │
│   ├── admin/                    # Admin UI
│   │   ├── src/
│   │   │   ├── pages/
│   │   │   │   ├── agents/       # Agent CRUD + editor
│   │   │   │   ├── channels/     # Channel binding management
│   │   │   │   ├── knowledge/    # Knowledge file editor
│   │   │   │   ├── chat/         # Test chat window
│   │   │   │   └── dashboard/    # Overview & monitoring
│   │   │   └── api/              # Admin API routes
│   │   └── package.json
│   │
│   └── shared/                   # Shared types & utilities
│       ├── src/
│       │   ├── types.ts          # Common type definitions
│       │   └── config.ts         # Configuration schema
│       └── package.json
│
├── agents/                       # Agent config packages (on EFS)
│   ├── _templates/               # Built-in templates
│   │   ├── ops-assistant/        # From OpsAgent
│   │   ├── sa-assistant/         # SA/售前助手
│   │   ├── doc-qa/               # Document Q&A
│   │   └── blank/                # Empty starter
│   └── (user-created agents)
│
├── infra/                        # AWS CDK
│   ├── bin/app.ts
│   └── lib/
│       ├── claw-stack.ts         # Main stack
│       └── member-role-stack.ts  # Cross-account (optional)
│
├── Dockerfile
├── docker-compose.yaml           # Local development
├── package.json                  # Workspace root
├── tsconfig.json
└── CLAUDE.md                     # Meta: ClaudeClaw 自己的开发指令
```

---

## Phase Plan

### Phase 1 — Foundation (MVP)

**Goal**: 单个 Agent 能通过 Slack 对话，Agent 由配置包定义。

#### 1.1 Project Scaffolding
- [ ] Monorepo setup (pnpm workspace)
- [ ] TypeScript config
- [ ] Shared types package
- [ ] Docker + docker-compose for local dev

#### 1.2 Agent Runtime (from OpsAgent)
- [ ] `claude-client.ts` — Claude Code CLI subprocess spawner
  - Spawn `claude` CLI with `--output-format json`
  - Support `--resume` for session continuity
  - Support `--allowedTools` for security boundary
  - Support `--model` selection
- [ ] `agent-loader.ts` — Load agent config package from filesystem
  - Read config.yaml for runtime settings
  - Validate agent package structure
- [ ] `claudemd-builder.ts` — Assemble CLAUDE.md from agent package
  - Agent identity & rules (from CLAUDE.md template)
  - Knowledge summaries (from knowledge/*.md)
  - Skill index (from skills/*.md)
  - Response format instructions
- [ ] `knowledge-loader.ts` — Knowledge file management
  - Scan knowledge/ directory
  - Generate summaries for CLAUDE.md injection
- [ ] `mcp-loader.ts` — Generate MCP config from agent's mcp.json
- [ ] `session-manager.ts` — In-memory session store with TTL

#### 1.3 Channel Gateway (Slack first)
- [ ] HTTP server (Express)
- [ ] Slack adapter (Events API + Web API)
  - Webhook verification
  - Message receive / send
  - Typing indicator
  - Thread support
- [ ] Message router (channel:user -> agent mapping)
  - Default: all messages to a single agent
  - Config-driven routing rules

#### 1.4 First Agent Template: ops-assistant
- [ ] Migrate OpsAgent's knowledge files
- [ ] Migrate OpsAgent's scripts
- [ ] Create config.yaml
- [ ] Verify end-to-end: Slack message -> Agent response

#### 1.5 Local Development Experience
- [ ] docker-compose: gateway + local Slack tunnel (ngrok/cloudflared)
- [ ] `.env.example` with required variables
- [ ] README with setup instructions

**Deliverable**: 在 Slack 里和一个 Ops Agent 对话，体验和 OpsAgent 一致，但架构已经是通用的。

---

### Phase 2 — Multi-Agent & Admin

**Goal**: 支持多个 Agent，Web UI 管理。

#### 2.1 Multi-Agent Routing
- [ ] Agent registry (scan agents/ directory)
- [ ] Routing rules engine
  - By channel (Slack #ops-channel -> ops-agent)
  - By keyword/intent (optional)
  - By user group (optional)
  - Default/fallback agent
- [ ] DynamoDB for routing config persistence

#### 2.2 More Channel Adapters
- [ ] Microsoft Teams adapter (Bot Framework)
- [ ] Feishu/Lark adapter
- [ ] WebChat adapter (WebSocket, for admin UI)

#### 2.3 Admin UI (React SPA)
- [ ] Dashboard — agent list, active sessions, recent queries
- [ ] Agent Editor
  - Create new agent (from template or blank)
  - Edit CLAUDE.md (Monaco editor with markdown preview)
  - Manage knowledge files (upload/edit/delete)
  - Manage skills
  - Configure MCP plugins
  - Set allowed tools & security boundary
- [ ] Channel Binding
  - Map agent -> channel(s)
  - Manage platform credentials
- [ ] Test Chat — talk to any agent from the admin UI
- [ ] Audit Log — query history with timing and token usage

#### 2.4 Second Agent Template: sa-assistant
- [ ] SA/售前场景的 CLAUDE.md
- [ ] 产品知识库模板
- [ ] AWS 服务对比/推荐技能
- [ ] 客户 FAQ 模板

**Deliverable**: Web UI 管理多个 Agent，通过 Teams/Slack/Feishu 交付。

---

### Phase 3 — Tool System & Hardening

**Goal**: 完善 Tool 体系，生产可用。

#### 3.1 Tool Template System (Level 2 Tools)
- [ ] REST API tool template (YAML -> MCP server)
- [ ] Database query tool template
- [ ] File processing tool template
- [ ] Tool template registry in admin UI

#### 3.2 AI Tool Generation (Level 3 Tools)
- [ ] "Describe a tool" -> Claude Code generates MCP server
- [ ] Generated tool sandbox & validation
- [ ] One-click deploy generated tool

#### 3.3 Production Hardening
- [ ] Rate limiting per user/channel
- [ ] Token budget per agent
- [ ] Error handling & retry
- [ ] Health check & metrics (CloudWatch)
- [ ] Graceful shutdown & session migration

#### 3.4 AWS CDK Deployment
- [ ] Full CDK stack (VPC, ECS, EFS, ALB, DynamoDB)
- [ ] One-command deployment
- [ ] Environment separation (dev/staging/prod)

#### 3.5 More Agent Templates
- [ ] Customer support agent
- [ ] Security audit agent
- [ ] Cost optimization agent
- [ ] Documentation Q&A agent

**Deliverable**: 生产级平台，客户可以自己创建和部署 Agent。

---

### Phase 4 — Ecosystem (Future)

- [ ] Agent marketplace (share templates)
- [ ] Multi-tenant support
- [ ] SSO integration (SAML/OIDC)
- [ ] Voice channel support
- [ ] Agent-to-Agent collaboration
- [ ] Terraform module (alternative to CDK)
- [ ] AWS Marketplace listing

---

## Key Design Decisions

### 1. Why Claude Code CLI, not SDK/API?

Claude Code CLI provides:
- Built-in tools (Read, Write, Edit, Bash, Glob, Grep)
- Native MCP support
- Session resume (`--resume`)
- CLAUDE.md as natural system prompt
- Anthropic maintains and upgrades it

Trade-off: CLI subprocess is heavier than direct API calls, but the built-in capabilities far outweigh the overhead.

### 2. Why TypeScript?

- OpsAgent (proven codebase) is TypeScript
- Bot Framework SDK (Teams) is TypeScript-first
- Slack Bolt SDK has excellent TypeScript support
- Web admin UI naturally fits the same stack
- pnpm workspace for clean monorepo

### 3. Why EFS for Agent Packages?

- Agent packages are files (markdown, yaml, scripts) — filesystem is natural
- Hot reload: edit a file, next query picks it up
- Shared across ECS tasks
- Easy to backup (EFS -> S3)
- Git-friendly: can version control agent packages

### 4. Why DynamoDB for Metadata?

- Routing rules, session metadata, audit logs
- Serverless, zero maintenance
- Pay-per-request for unpredictable workloads
- Fast key-value lookups for session routing

---

## From OpsAgent — What to Reuse

| Component | Reuse Strategy |
|-----------|---------------|
| `claude-client.ts` | Direct port, generalize for multi-agent |
| `message-handler.ts` | Refactor into gateway router |
| `adapters/teams.ts` | Direct port to Phase 2 |
| `adapters/slack.ts` | Direct port to Phase 1 |
| `adapters/feishu.ts` | Direct port to Phase 2 |
| `admin.html` | Rewrite as React SPA (Phase 2) |
| `glossary-loader.ts` | Generalize into knowledge-loader |
| `skills-loader.ts` | Port as-is |
| `plugin-loader.ts` | Port as mcp-loader |
| `audit-logger.ts` | Port as-is |
| CDK stack | Adapt for multi-agent architecture |
| Dockerfile | Adapt for monorepo build |
| Knowledge files | First agent template (ops-assistant) |
| Shell scripts | First agent template scripts |

---

## Getting Started (Phase 1.1)

```bash
# Init workspace
cd /Users/ychchen/warren_ws/claude-code-claw
pnpm init
# ... scaffold packages
```

Ready to build.
