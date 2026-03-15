# Agent Builder - 自动化创建 Agent

## 概述

通过自然语言描述自动生成完整的 Agent 配置包。利用 Claude CLI 本身（dogfooding）完成多阶段生成流程。Agent Builder 感知平台上的共享工具注册表，智能决策复用已有工具或生成新工具。

## 设计目标

1. 用户用一句话描述需求，自动生成可运行的 Agent
2. 支持从现有 Agent/模板 fork 并定制
3. 多阶段流程：分析 → 设计 → 工具规划 → 配置 → 知识 → 审查 → 用户确认
4. 通过 Admin API 触发，支持 SSE 流式进度推送
5. 审查阶段输出结构化 diff，用户可选择 refine 或直接部署
6. 平台级工具注册表，工具可跨 Agent 复用

---

## Part 1: 平台工具注册表 (Tool Registry)

### 问题

当前工具是 agent 级别的（`agents/{agent}/tools/*.yaml`），没有共享机制。不同 agent 可能重复定义相同工具（如 AWS Pricing API），且新建 agent 时无法感知平台上已有哪些工具。

### 设计

引入 **平台级共享工具目录**（`tools/`），与 agent 级工具并存：

```
tools/                              # 平台共享工具注册表
  aws-pricing.yaml                  # 共享工具
  well-architected.yaml
  github-api.yaml
  ...

agents/{agent-name}/
  tools/                            # Agent 私有工具（仅本 agent 使用）
    custom-internal-api.yaml
  config.yaml                       # 通过 shared_tools 引用共享工具
```

### 工具解析优先级

Agent 使用工具时，按以下优先级解析：

```
1. Agent 私有工具:  agents/{agent}/tools/{name}.yaml
2. 平台共享工具:    tools/{name}.yaml
```

同名时 agent 私有工具覆盖共享工具（允许 agent 定制化覆盖）。

### config.yaml 中引用共享工具

```yaml
# agents/arch-reviewer/config.yaml
model: claude-sonnet-4-5
allowed_tools: Read,Grep,Bash

# 引用平台共享工具（按名称）
shared_tools:
  - aws-pricing
  - well-architected

# Agent 私有工具仍然从 agents/{agent}/tools/ 自动加载
```

### 工具元数据

共享工具的 YAML 增加元数据头，供 Agent Builder 做工具发现：

```yaml
# tools/aws-pricing.yaml
name: aws-pricing
type: rest-api
description: "Query AWS service pricing (EC2, RDS, S3, etc.)"
tags: [aws, pricing, cost]
version: "1.0"

config:
  baseUrl: https://pricing.us-east-1.amazonaws.com
  auth:
    type: none
  endpoints:
    - name: get_products
      method: GET
      path: /products
      params: [ServiceCode, region]
      description: Get AWS service pricing for a specific service
```

新增字段（相比现有 tool YAML）：
- `description`: 人类可读的工具描述（Agent Builder 用于匹配）
- `tags`: 标签列表（用于分类和搜索）
- `version`: 语义版本号

### 工具注册表 Admin API

```
GET    /admin/api/tools                    # 列出所有共享工具
GET    /admin/api/tools/:name              # 获取工具详情
POST   /admin/api/tools                    # 创建共享工具
PUT    /admin/api/tools/:name              # 更新工具
DELETE /admin/api/tools/:name              # 删除工具
GET    /admin/api/tools/:name/usage        # 查看哪些 agent 在使用此工具
```

### 工具部署流程变更

现有 `ToolTemplateManager.deployTools()` 需要扩展：

```
deployTools(agentDir, workDir)
  │
  ├── 1. 加载 agent 私有工具:  agents/{agent}/tools/*.yaml
  ├── 2. 加载共享工具引用:     读取 config.yaml 的 shared_tools 列表
  │      └── 从 tools/{name}.yaml 加载每个共享工具
  ├── 3. 合并（私有优先）
  └── 4. 生成 MCP servers + 更新 mcp.json（同现有逻辑）
```

### 实现位置

```
tools/                              # 共享工具 YAML 文件目录（新建）

packages/runtime/src/
  tool-registry.ts                  # 工具注册表：加载、搜索、CRUD（新文件）
  tool-templates/manager.ts         # 扩展 deployTools() 支持 shared_tools

packages/shared/src/
  types.ts                          # 新增 SharedToolMeta, ToolRegistryEntry

packages/gateway/src/
  admin-api.ts                      # 新增 /tools 路由组
```

---

## Part 2: Agent Builder 工作流

### 生成产物

```
agents/{agent-name}/
  config.yaml      # 模型、工具、guardrails、memory、shared_tools 引用
  CLAUDE.md        # 身份、规则、能力
  knowledge/       # 领域知识文件（含 front-matter）
  skills/          # 技能指令文件
  tools/           # Agent 私有工具（如果需要新建）
```

### 工作流阶段

```
用户描述 + (可选)fork源
     │
     ▼
┌──────────┐   分析需求，推荐模板           ┌──────────┐
│ Analyze   │ → 提取功能点/约束/领域 ──────→ │  Design   │
└──────────┘                                └────┬─────┘
                                                  │ 生成 CLAUDE.md
                                                  ▼
                                            ┌──────────┐
                                            │  Tools    │ → 匹配已有工具 / 生成新工具
                                            └────┬─────┘
                                                  │
                                                  ▼
                                            ┌──────────┐
                                            │ Configure │ → 生成 config.yaml
                                            └────┬─────┘
                                                  │
                                                  ▼
                                            ┌──────────┐
                                            │ Knowledge │ → 生成 knowledge/ + skills/
                                            └────┬─────┘
                                                  │
                                                  ▼
                                            ┌──────────┐
                                            │  Review   │ → 校验配置，输出摘要
                                            └────┬─────┘
                                                  │
                                                  ▼
                                           用户确认 / Refine
                                                  │
                                                  ▼
                                            ┌──────────┐
                                            │  Deploy   │ → 写入 agents/ 目录，热加载
                                            └──────────┘
```

### Stage 1: Analyze

**输入**：用户描述 + 可选 fork 源（agent name 或 template name）
**输出**：结构化需求分析

```typescript
interface AnalyzeResult {
  agentName: string;           // 建议的 agent slug (kebab-case)
  displayName: string;         // 显示名称
  description: string;         // 一句话描述
  domain: string;              // 领域 (devops, architecture, data, etc.)
  capabilities: string[];      // 核心能力列表
  constraints: string[];       // 约束/限制
  suggestedTemplate: string;   // 推荐的基础模板 (blank/ops-assistant/sa-assistant)
  suggestedBuiltinTools: string[]; // 建议的 Claude Code 内置工具
  needsCustomTools: boolean;   // 是否需要自定义工具
  needsKnowledge: boolean;     // 是否需要生成知识文件
  needsGuardrails: boolean;    // 是否需要 guardrails
  forkSource?: string;         // fork 来源 (如指定)
}
```

**逻辑**：
- 如果用户指定了 fork 源，读取源 agent 的完整配置作为参考
- 如果没有指定，根据描述匹配最佳模板
- 使用 Claude 做一次结构化输出（JSON）

### Stage 2: Design

**输入**：AnalyzeResult + (fork 源的 CLAUDE.md，如有)
**输出**：CLAUDE.md 内容（string）

**逻辑**：
- 生成 agent 身份、角色定义、规则、能力描述
- 如果是 fork，基于源 CLAUDE.md 做针对性修改
- 参考现有模板的 CLAUDE.md 风格保持一致

### Stage 3: Tools (新增阶段)

**输入**：AnalyzeResult + 平台工具注册表摘要
**输出**：工具决策

```typescript
interface ToolsResult {
  // 复用平台共享工具
  reusedTools: Array<{
    name: string;              // 工具名称（tools/ 目录下的）
    reason: string;            // 为什么选择这个工具
  }>;
  // 需要新建的工具
  newTools: Array<{
    name: string;
    type: 'rest-api' | 'database' | 'shell-script';
    scope: 'shared' | 'private';  // 建议放到平台共享还是 agent 私有
    yaml: string;              // 完整的工具 YAML 定义
    reason: string;
  }>;
  // 不需要自定义工具的说明
  noToolsReason?: string;
}
```

**核心逻辑**：

```
1. 从 ToolRegistry 获取所有共享工具的元数据摘要：
   [{name, type, description, tags, endpoints/scripts 列表}]

2. 如果是 fork，也获取源 agent 的私有工具

3. 将工具摘要 + 用户需求 + capabilities 列表发给 Claude：
   "以下是平台上已有的工具，请决定：
    - 哪些已有工具可以复用？
    - 是否需要新建工具？如果需要，生成 YAML 定义
    - 新工具应该是共享的还是 agent 私有的？"

4. Claude 返回结构化 JSON (ToolsResult)
```

**工具推荐策略**：

| 场景 | 决策 |
|------|------|
| 已有工具完全匹配 | 复用，加入 `shared_tools` |
| 已有工具部分匹配 | 复用 + 新建补充工具 |
| 没有匹配的工具 | 新建工具 |
| 工具可被其他 agent 复用 | scope = `shared`（放入 `tools/`） |
| 工具仅本 agent 使用 | scope = `private`（放入 `agents/{agent}/tools/`） |

### Stage 4: Configure

**输入**：AnalyzeResult + ToolsResult + (fork 源的 config.yaml，如有)
**输出**：config.yaml 内容（string）

**生成内容**：
- model 选择（根据复杂度）
- allowed_tools 列表（Claude Code 内置工具）
- shared_tools 列表（来自 ToolsResult.reusedTools）
- guardrails 规则（如果需要）
- memory 配置
- timeout、max_turns 等运行参数

### Stage 5: Knowledge

**输入**：AnalyzeResult + CLAUDE.md
**输出**：knowledge/ 和 skills/ 文件列表

```typescript
interface KnowledgeResult {
  knowledgeFiles: Array<{
    filename: string;
    content: string;    // 含 front-matter (tier, summary, keywords)
  }>;
  skillFiles: Array<{
    filename: string;
    content: string;
  }>;
}
```

**逻辑**：
- 如果 `needsKnowledge = false`，跳过此阶段
- 如果是 fork，复制源 agent 的知识文件并根据新需求调整
- 生成的知识文件包含正确的 front-matter metadata

### Stage 6: Review

**输入**：所有前序阶段的输出
**输出**：审查报告

```typescript
interface ReviewResult {
  summary: string;             // 人类可读的摘要
  files: Array<{               // 将要创建/修改的文件清单
    path: string;
    content: string;
    action: 'create' | 'overwrite';
  }>;
  toolSummary: {               // 工具决策摘要
    reused: string[];          // 复用的共享工具名
    newShared: string[];       // 新建的共享工具名
    newPrivate: string[];      // 新建的私有工具名
  };
  warnings: string[];          // 潜在问题警告
  score: number;               // 0-100 质量评分
}
```

**校验规则**：
- config.yaml 格式正确且所有必填字段存在
- CLAUDE.md 非空且包含角色定义
- knowledge 文件 front-matter 格式正确
- guardrails 模式是合法正则
- agent name 不与现有 agent 冲突（除非是覆盖）
- 引用的 shared_tools 在注册表中存在
- 新建工具的 YAML 格式正确（可被 ToolTemplateManager 解析）

### Stage 7: Deploy

**输入**：用户确认的 ReviewResult
**输出**：创建文件 + 热加载

**逻辑**：
1. 创建 `agents/{agentName}/` 目录结构
2. 写入 config.yaml、CLAUDE.md、knowledge/、skills/
3. 写入 agent 私有工具到 `agents/{agentName}/tools/`
4. 写入新的共享工具到 `tools/`（scope = shared 的）
5. 调用 `reloadAgent()` 热加载
6. 返回新 agent 的基本信息

---

## Part 3: Fork 模式

当用户指定 fork 源时：

```
POST /admin/api/agents/generate
{
  "description": "在 sa-assistant 基础上，增加成本优化分析能力",
  "forkFrom": "sa-assistant"
}
```

流程差异：
- Analyze 阶段读取源 agent 的完整配置
- Design 阶段基于源 CLAUDE.md 做增量修改（而非从零生成）
- Tools 阶段继承源 agent 的工具引用 + 评估是否需要新增
- Configure 阶段继承源 config.yaml，只修改差异部分
- Knowledge 阶段复制源知识文件 + 生成新增的知识文件

---

## Part 4: API 设计

### 工具注册表 API

```
GET    /admin/api/tools                       # 列出所有共享工具
GET    /admin/api/tools/:name                 # 获取工具详情（含 YAML 内容）
POST   /admin/api/tools                       # 创建共享工具 {name, yaml}
PUT    /admin/api/tools/:name                 # 更新工具 YAML
DELETE /admin/api/tools/:name                 # 删除工具
GET    /admin/api/tools/:name/agents          # 查看哪些 agent 引用此工具
```

### Agent Builder API

#### 发起构建

```
POST /admin/api/agents/generate
Content-Type: application/json

{
  "description": "创建一个 AWS 架构评审 Agent，能分析架构图并给出安全和成本优化建议",
  "forkFrom": "sa-assistant",     // 可选
  "options": {                     // 可选覆盖
    "agentName": "arch-reviewer",  // 指定名称
    "model": "claude-sonnet-4-5"   // 指定模型
  }
}

Response 201:
{ "buildId": "bld_xxx", "streamUrl": "/admin/api/agents/generate/bld_xxx/stream" }
```

#### SSE 进度流

```
GET /admin/api/agents/generate/:buildId/stream
Accept: text/event-stream

event: stage
data: {"stage": "analyze", "status": "running"}

event: stage
data: {"stage": "analyze", "status": "done", "result": {...}}

event: stage
data: {"stage": "tools", "status": "running"}

event: stage
data: {"stage": "tools", "status": "done", "result": {"reused": ["aws-pricing"], "new": ["arch-diagram-parser"]}}

...

event: review
data: {"summary": "...", "files": [...], "toolSummary": {...}, "warnings": [...], "score": 85}

event: waiting
data: {"message": "等待用户确认..."}
```

#### 确认/修改/取消

```
POST /admin/api/agents/generate/:buildId/confirm
Response 200: { "agentId": "arch-reviewer", "status": "deployed" }

POST /admin/api/agents/generate/:buildId/refine
{ "feedback": "不要新建工具，只复用已有的 aws-pricing 和 well-architected" }
Response 200: (从 Tools 阶段开始重跑，SSE 推送更新)

POST /admin/api/agents/generate/:buildId/cancel
Response 200: { "status": "cancelled" }
```

---

## Part 5: 实现位置

```
tools/                                  # 平台共享工具 YAML 文件目录（新建）

packages/shared/src/
  types.ts                              # 新增类型定义

packages/runtime/src/
  tool-registry.ts                      # 工具注册表：加载、搜索、CRUD（新文件）
  agent-builder.ts                      # 核心构建器：多阶段流程编排（新文件）
  agent-builder-prompts.ts              # 各阶段的 system prompt 模板（新文件）
  tool-templates/manager.ts             # 扩展 deployTools() 支持 shared_tools

packages/gateway/src/
  admin-api.ts                          # 新增 /tools 和 /agents/generate 路由组
```

### 依赖方向

```
shared (types) ← runtime (tool-registry, agent-builder) ← gateway (API routes)
```

符合现有架构约束，不引入新的依赖方向。

---

## Part 6: 阶段实现策略

每个阶段都是一次 Claude CLI 调用（通过现有 `ClaudeClient`），使用针对性的 system prompt 和结构化输出约束：

```typescript
// agent-builder.ts 核心流程
async function* buildAgent(request: AgentBuildRequest): AsyncGenerator<BuildEvent> {
  const state = new BuildState(request);

  // Stage 1: Analyze
  yield { stage: 'analyze', status: 'running' };
  state.analyzeResult = await runStage('analyze', state);
  yield { stage: 'analyze', status: 'done', result: state.analyzeResult };

  // Stage 2: Design
  yield { stage: 'design', status: 'running' };
  state.claudeMd = await runStage('design', state);
  yield { stage: 'design', status: 'done', result: { preview: state.claudeMd.slice(0, 500) } };

  // Stage 3: Tools (感知工具注册表)
  yield { stage: 'tools', status: 'running' };
  const toolCatalog = await toolRegistry.getCatalogSummary();
  state.toolsResult = await runStage('tools', state, { toolCatalog });
  yield { stage: 'tools', status: 'done', result: state.toolsResult };

  // Stage 4: Configure
  yield { stage: 'configure', status: 'running' };
  state.configYaml = await runStage('configure', state);
  yield { stage: 'configure', status: 'done', result: { preview: state.configYaml.slice(0, 500) } };

  // Stage 5: Knowledge
  if (state.analyzeResult.needsKnowledge) {
    yield { stage: 'knowledge', status: 'running' };
    state.knowledgeResult = await runStage('knowledge', state);
    yield { stage: 'knowledge', status: 'done', result: state.knowledgeResult };
  }

  // Stage 6: Review (本地校验，不调 Claude)
  yield { stage: 'review', status: 'running' };
  state.reviewResult = validateAndReview(state);
  yield { stage: 'review', status: 'done', result: state.reviewResult };

  // 等待用户确认
  yield { stage: 'waiting', status: 'pending' };
}
```

### Refine 流程

用户发起 refine 时，根据 feedback 内容智能判断从哪个阶段开始重跑：

| Feedback 关键词 | 重跑起点 |
|-----------------|---------|
| 工具/tool 相关 | Stage 3 (Tools) |
| 配置/model/guardrail 相关 | Stage 4 (Configure) |
| 角色/身份/规则 相关 | Stage 2 (Design) |
| 知识/knowledge 相关 | Stage 5 (Knowledge) |
| 其他/不确定 | Stage 2 (Design) 全部重跑 |

---

## Part 7: Prompt 设计原则

1. **每个阶段独立 prompt**，上下文只传入该阶段需要的输入（避免 token 浪费）
2. **强制 JSON 输出**，使用 `output_format: json` + schema 描述
3. **fork 模式下注入源配置**作为参考，要求 AI 做增量修改
4. **包含现有模板示例**作为 few-shot，保持风格一致
5. **Tools 阶段注入工具目录摘要**，要求 AI 先评估复用再考虑新建

### Tools 阶段 Prompt 示例

```
你是一个 Agent 工具规划专家。

## 任务
根据 Agent 的需求分析结果，决定该 Agent 需要哪些自定义工具。

## 平台已有的共享工具
{toolCatalog}

## Agent 需求
- 名称: {agentName}
- 描述: {description}
- 能力需求: {capabilities}

## 规则
1. 优先复用已有工具。只有当已有工具无法满足需求时才新建工具。
2. 新工具如果可能被其他 Agent 复用，scope 设为 "shared"；否则设为 "private"。
3. 工具定义必须是合法的 YAML，符合以下 schema: {toolYamlSchema}
4. 每个工具必须有 name, type, description, tags 字段。

## 输出格式
返回 JSON: {toolsResultSchema}
```
