# ClaudeClaw vs Nexus-AI 对比分析

## 一、项目定位

| 维度 | ClaudeClaw | Nexus-AI |
|------|-----------|----------|
| **定位** | Agent 交付平台 — 配置即 Agent | Agent 开发平台 — 自然语言生成 Agent |
| **核心理念** | Agent = 配置包 (CLAUDE.md + config.yaml + knowledge/)，通过 Claude Code CLI 驱动 | Agent = 代码包 (Python code + tools + prompts)，通过 Strands Agents 框架驱动 |
| **语言** | TypeScript (Node.js) | Python 3.13+ |
| **AI 引擎** | Claude Code CLI (封装 Bedrock) | Strands Agents SDK (直接调 Bedrock API) |
| **代码规模** | ~67K 行 TS | ~156K 行 Python |

## 二、架构对比

### ClaudeClaw

```
Web 前端 (React SPA)
     ↓ HTTP
Gateway (Express/Fastify, 消息路由, 平台适配)
     ↓
Runtime (Claude CLI wrapper, Agent loader, Session)
     ↓
Shared (types, config, logger)
```

- **严格单向依赖**，ESLint 强制约束
- 轻量三层架构，monorepo (pnpm workspace)

### Nexus-AI

```
Web 前端 (Next.js 14)  ←→  API (FastAPI)  ←→  Worker (SQS Polling)
                                ↓
                         agent_factory (Strands Agent)
                                ↓
                         AWS Bedrock
MCP Server (FastMCP) → agent_factory (内部直调)
```

- **四端服务架构** (Web + API + Worker + MCP Server)
- 通过 SQS 实现异步任务解耦
- 数据存储全部在 AWS (DynamoDB + S3 + SQS)

## 三、核心差异

### 1. Agent 定义方式

**ClaudeClaw — 配置驱动 (Config-as-Agent)**

```yaml
# agents/my-agent/config.yaml
model: claude-sonnet-4-5
allowed_tools: [Bash, Read, Write]
guardrails:
  output_must_not_contain:
    - pattern: "rm -rf"
max_turns: 10
memory:
  enabled: true
```

```markdown
# agents/my-agent/CLAUDE.md
你是一个 AWS 架构师...
```

- 零代码定义 Agent，纯配置 + Markdown
- 利用 Claude Code CLI 的完整能力（tool use, multi-turn）

**Nexus-AI — 代码驱动 (Code-as-Agent)**

```python
# 通过 agent_factory 创建
agent = create_agent_from_prompt_template("stock_analyst", "production")
result = agent("分析 AAPL 股票")
```

```yaml
# prompts/generated_agents_prompts/stock_analyst.yaml
agent:
  name: "stock_analyst"
  versions:
    - version: "latest"
      system_prompt: |
        你是一个股票分析师...
      metadata:
        tools_dependencies: ["strands_tools/http_request"]
```

- Agent 本身是 Python 代码
- 工具也是 Python 函数 (`@tool` 装饰器)

### 2. Agent 创建方式

| | ClaudeClaw | Nexus-AI |
|--|-----------|----------|
| **创建方式** | 手动写配置文件 (CLAUDE.md + config.yaml) | 自然语言描述 → 8 个 System Agent 协作自动生成 |
| **工具** | 复用 Claude Code 内置工具 (Bash, Read, Write, etc.) | 自动生成 Python 工具代码 |
| **Prompt** | 手写 Markdown | AI 自动生成 + 手动调优 |

### 3. 交付通道

| | ClaudeClaw | Nexus-AI |
|--|-----------|----------|
| **主要通道** | 企业 IM (飞书、Slack、Teams) | Web 控制台 + MCP Server |
| **适配器模式** | PlatformAdapter 接口，已实现飞书 WebSocket | Next.js Web Chat UI + SSE 流式 |
| **MCP** | Agent-as-Tool 内部编排 | MCP Server 对外暴露 Agent 给 IDE |

## 四、优势分析

### ClaudeClaw 的优势

1. **零代码 Agent 定义** — 纯配置 + Markdown，业务人员也能定义 Agent，门槛极低
2. **IM 原生交付** — 直接在飞书/Slack 中使用，贴近企业实际工作流，用户无需切换工具
3. **Claude Code CLI 全能力** — Agent 天然拥有代码执行、文件读写、搜索等能力，不需要自己实现工具
4. **运行时治理 (Harness)** — 完整的 guardrails、tiered context、memory、feedback loop、circuit breaker，工程化程度高
5. **架构简洁清晰** — 三层单向依赖，ESLint 强制约束，易于维护
6. **轻量部署** — Node.js 单进程即可运行，不依赖 DynamoDB/SQS/S3 等重基础设施

### Nexus-AI 的优势

1. **Agent Build Agent** — 自然语言自动生成完整 Agent（代码 + 工具 + Prompt），这是最大亮点
2. **完整 Web 控制台** — 项目管理、Agent 管理、多模态对话、构建进度追踪、agent graph 可视化
3. **多模态处理** — 支持图片/PDF/Excel/Word 上传解析，内容自动注入对话
4. **MCP Server 对外暴露** — Agent 可以被 Kiro/Claude Code/Cursor 等 IDE 直接调用
5. **异步任务架构** — SQS + Worker 实现长时间任务解耦，支持断点续跑
6. **丰富的 Agent 生态** — 20+ 预置 Agent（AWS 定价、股票分析、医疗文档、Logo 设计等）
7. **SSO 企业认证** — SAML 2.0 / IAM Identity Center
8. **CLI 工具链** — `nexus-cli` 一键初始化基础设施、管理服务、同步制品
9. **多模型支持** — 不限于 Claude，支持 Ollama/OpenAI/Gemini/Mistral 等

## 五、劣势分析

### ClaudeClaw 的劣势

1. **无 Web 控制台**（admin 模块尚未完善）— 管理 Agent 需要手动编辑文件
2. **无自动 Agent 生成能力** — 必须手动编写配置
3. **强依赖 Claude Code CLI** — 与 Anthropic 生态深度绑定，无法切换其他模型
4. **无多模态处理** — 目前未实现文件上传/解析
5. **无异步任务系统** — 没有 Worker 概念，长时间任务可能阻塞
6. **Agent 能力受限于 CLI** — 不像代码 Agent 可以自由扩展工具

### Nexus-AI 的劣势

1. **部署复杂** — 依赖 DynamoDB + SQS + S3 + 可选 IAM Identity Center，运维成本高
2. **无 IM 渠道集成** — 只有 Web UI 和 MCP，缺乏飞书/Slack/Teams 等企业 IM 直达能力
3. **无运行时治理** — 缺少 guardrails、circuit breaker、rate limiting 等生产保护
4. **无跨会话记忆** — 没有 ClaudeClaw 的 agent-level + user-level memory 系统
5. **代码复杂度高** — 156K 行 Python，`agent_factory.py` 单文件 1380 行，维护成本高
6. **工具需要自己写** — 每个 Agent 的工具都是 Python 代码，不像 ClaudeClaw 复用 CLI 内置能力

## 六、互补性总结

```
              ClaudeClaw                    Nexus-AI
              ─────────                     ────────
创建 Agent:   手动配置 (低门槛)      ←→     AI 自动生成 (更智能)
交付通道:     IM 原生 (飞书/Slack)   ←→     Web + MCP (IDE 集成)
运行治理:     完整 harness           ←→     基本缺失
工具系统:     复用 CLI 内置          ←→     自定义 Python 工具
多模态:       缺失                   ←→     完整支持
基础设施:     轻量 (Node.js)         ←→     重量 (AWS 全家桶)
Agent 生态:   模板为主               ←→     20+ 预置 Agent
```

**如果要合并两者的优势**，理想的平台应该是：

- Nexus-AI 的 **Agent Build Agent** 能力（自动生成）
- ClaudeClaw 的 **IM 交付通道**（飞书/Slack）
- ClaudeClaw 的 **运行时 Harness**（guardrails + memory + feedback loop）
- Nexus-AI 的 **Web 控制台 + MCP Server**
- Nexus-AI 的 **多模态处理** 能力
- ClaudeClaw 的 **配置即 Agent** 简洁模型（适合简单场景）+ Nexus-AI 的代码 Agent（适合复杂场景）
