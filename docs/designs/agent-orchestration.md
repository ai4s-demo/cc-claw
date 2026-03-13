# Agent-as-a-Tool Orchestration Design

## Overview

This design enables "router" or "orchestrator" agents to invoke other ClaudeClaw agents as tools, allowing complex multi-agent workflows where a coordinator delegates specialized tasks to sub-agents.

## Config Format

Agents declare available sub-agents in their `config.yaml`:

```yaml
name: ops-orchestrator
model: us.anthropic.claude-opus-4-6-v1
allowed_tools: Agent(*)
timeout_ms: 600000

available_agents:
  - id: cost-analyzer
    description: "Analyze AWS cost and usage data, identify trends and anomalies"
  - id: security-auditor
    description: "Check security posture, scan for vulnerabilities and compliance issues"
  - id: infra-deployer
    description: "Deploy and configure cloud infrastructure using Terraform"
```

**Key points:**
- `available_agents` is an array of `{id, description}` objects
- `id` must match an existing agent directory name in `agents/`
- `description` is shown to the orchestrator agent as the tool description
- Orchestrator must include `Agent(*)` in `allowed_tools` or specific agent IDs like `Agent(cost-analyzer,security-auditor)`

## MCP Server Generation

### Pattern

Follow the existing `tool-templates/` pattern:
1. `ToolTemplateManager` scans for tool definitions
2. `generator.ts` generates a self-contained MCP server script
3. Script is written to `<workDir>/generated-tools/`
4. Entry is added to `<workDir>/config/mcp.json`

### Implementation

**New file:** `packages/runtime/src/agent-templates/generator.ts`

Generate a Node.js (not Python) MCP server that:

```typescript
// Pseudocode structure of generated server
import { FastMCP } from 'fastmcp';
import fetch from 'node-fetch';

const mcp = new FastMCP('agent-orchestrator');

// Generate one tool per available_agent
mcp.tool({
  name: 'cost-analyzer',
  description: 'Analyze AWS cost and usage data, identify trends and anomalies',
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Task or question for the agent' }
    },
    required: ['message']
  },
  handler: async ({ message }) => {
    const response = await fetch('http://localhost:8080/internal/agent-query', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': process.env.CLAW_INTERNAL_TOKEN
      },
      body: JSON.stringify({
        agentId: 'cost-analyzer',
        message,
        parentAgentId: process.env.PARENT_AGENT_ID,
        userId: process.env.PARENT_USER_ID,
        platform: process.env.PARENT_PLATFORM,
        timeoutMs: process.env.REMAINING_TIMEOUT_MS
      })
    });

    const result = await response.json();
    return result.text;
  }
});

mcp.run({ transport: 'stdio' });
```

**Key design choices:**
- **Node.js over Python**: Better integration with ClaudeClaw's TypeScript stack, easier to pass environment variables
- **HTTP call to internal API**: Clean separation, allows sub-agent to run through normal ClaudeClient.query() path
- **Environment variables for context**: Parent agent info passed via env when spawning MCP server
- **Result truncation**: Handled server-side in the internal API endpoint (not in MCP script)

### Deployment Flow

When `ClaudeClient.query()` is called for an agent with `available_agents`:

1. Check `agentConfig.availableAgents` (new field populated by `agent-loader.ts`)
2. If present, call `AgentTemplateManager.deployAgentTools(availableAgents, workDir, parentContext)`
3. Generate MCP server script with context env vars:
   - `PARENT_AGENT_ID`: The orchestrator agent ID
   - `PARENT_USER_ID`: Original user ID
   - `PARENT_PLATFORM`: Original platform
   - `REMAINING_TIMEOUT_MS`: Parent timeout minus elapsed time
   - `CLAW_INTERNAL_TOKEN`: Secret token for internal API auth
4. Write script to `<workDir>/generated-tools/agent-orchestrator-mcp.js`
5. Update `<workDir>/config/mcp.json` to register the server

## Internal Sub-Agent API

### Endpoint

**New route in `packages/gateway/src/server.ts`:**

```
POST /internal/agent-query
```

**Authentication:**
- Check `X-Internal-Token` header against `process.env.CLAW_INTERNAL_TOKEN`
- This token is NOT exposed to external clients
- Only the auto-generated MCP servers have access to it

**Request body:**
```typescript
{
  agentId: string;           // Target sub-agent ID
  message: string;           // User message for sub-agent
  parentAgentId: string;     // Orchestrator agent ID
  userId: string;            // Original user ID (for memory context)
  platform: string;          // Original platform (for memory context)
  timeoutMs?: number;        // Remaining timeout budget
}
```

**Response:**
```typescript
{
  text: string;              // Sub-agent response (truncated)
  durationMs: number;        // How long the sub-agent took
  truncated: boolean;        // Whether result was truncated
  agentId: string;           // Echo back the sub-agent ID
}
```

### Implementation

1. **Validate internal token** - reject if missing or invalid
2. **Load sub-agent config** - use `claudeClient.getAgentConfig(agentId)`
3. **Calculate sub-timeout** - min(requested timeout, parent timeout - elapsed)
4. **Invoke sub-agent** - call `claudeClient.query()` with:
   - `agentId`: target sub-agent
   - `userMessage`: message from request
   - `userId`, `platform`, `userName`: from request (for memory context)
   - Override `timeoutMs` on AgentConfig temporarily
5. **Truncate result** - default 4000 chars (configurable via `MAX_SUB_AGENT_RESULT_LENGTH` env var)
6. **Return metadata** - include durationMs for observability

**Rate limiting:**
- Sub-agent queries do NOT count against user rate limits (no `RateLimiter.check()` call)
- DO count against agent concurrency limits (existing `SessionManager` handles this)

**Error handling:**
- Sub-agent timeout → return error message as text
- Sub-agent not found → return "Agent not found" as text
- All errors returned as 200 OK with error text (MCP tool sees it as result, not HTTP error)

## Context and Session Management

### User Context

Sub-agents receive user context from memory:
- `userId` and `platform` passed from orchestrator
- `ClaudeClient.query()` loads user memory from `MemoryStore.getUserMemory(userId)`
- User context is injected into sub-agent message (same as normal queries)
- This allows sub-agents to access user preferences, recent topics, etc.

### Session Isolation

Sub-agents get **fresh sessions**:
- No session ID sharing between orchestrator and sub-agents
- Each sub-agent query starts a new Claude Code session
- Rationale: Avoids context pollution, keeps sub-agent tasks focused
- Sub-agent sessions are stored normally in SessionManager (can be resumed if user directly queries that agent later)

### Timeout Inheritance

Sub-agent timeout = `min(parent.timeout - elapsed, requested.timeout, sub-agent.config.timeout)`

Example:
- Orchestrator has 600s timeout, 100s elapsed → 500s remaining
- Sub-agent config has 300s timeout
- MCP tool request passes 400s → sub-agent gets min(500, 400, 300) = 300s

**Implementation:**
- Calculate `remainingTimeoutMs` in orchestrator's ClaudeClient.query() before spawning MCP server
- Pass via `REMAINING_TIMEOUT_MS` env var to MCP server
- Internal API endpoint calculates final timeout as min of all constraints

## Result Handling

### Truncation

Sub-agent results are truncated to prevent context overflow:

- Default: 4000 characters
- Configurable via `MAX_SUB_AGENT_RESULT_LENGTH` env var
- Truncation happens in `/internal/agent-query` handler before returning
- Response includes `truncated: true` flag
- Truncated suffix: `\n... (result truncated to 4000 chars)`

### Metadata

Sub-agent tool results include metadata for observability:

```
Agent "cost-analyzer" completed in 12.3s

[Result]
<sub-agent response text>

[Metadata]
- Duration: 12.3s
- Agent: cost-analyzer
- Result length: 3847 chars
```

This helps the orchestrator understand sub-agent performance and make decisions.

## Type Definitions

**New types in `packages/shared/src/types.ts`:**

```typescript
export interface AvailableAgent {
  /** Sub-agent ID (must match agent directory name) */
  id: string;
  /** Description shown to orchestrator agent as tool description */
  description: string;
}

export interface SubAgentQueryOptions {
  /** Target sub-agent ID */
  agentId: string;
  /** Message for the sub-agent */
  message: string;
  /** Orchestrator agent ID (for audit trail) */
  parentAgentId: string;
  /** Original user ID (for memory context) */
  userId: string;
  /** Original platform (for memory context) */
  platform: string;
  /** Remaining timeout budget in ms (optional) */
  timeoutMs?: number;
}

export interface SubAgentQueryResult {
  /** Sub-agent response (truncated if needed) */
  text: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Whether result was truncated */
  truncated: boolean;
  /** Sub-agent ID (echo) */
  agentId: string;
}
```

**Update `AgentConfig` in `packages/shared/src/types.ts`:**

```typescript
export interface AgentConfig {
  // ... existing fields ...

  /** Available sub-agents for orchestration (populated by agent-loader) */
  availableAgents?: AvailableAgent[];
}
```

## Affected Files

### New Files

1. `packages/runtime/src/agent-templates/generator.ts` - Generate Node.js MCP server for agent orchestration
2. `packages/runtime/src/agent-templates/manager.ts` - AgentTemplateManager class (similar to ToolTemplateManager)

### Modified Files

1. `packages/shared/src/types.ts`
   - Add `AvailableAgent`, `SubAgentQueryOptions`, `SubAgentQueryResult` types
   - Add `availableAgents?: AvailableAgent[]` to `AgentConfig`

2. `packages/runtime/src/agent-loader.ts`
   - Parse `available_agents` section from config.yaml
   - Populate `agentConfig.availableAgents` array
   - Validate that referenced agent IDs exist

3. `packages/runtime/src/claude-client.ts`
   - Check for `agentConfig.availableAgents` in query() method
   - Deploy agent tools before spawning Claude CLI (similar to tool template deployment)
   - Calculate remaining timeout and pass to MCP server via env vars

4. `packages/gateway/src/server.ts`
   - Add `POST /internal/agent-query` route
   - Implement internal token authentication
   - Handle sub-agent invocation with timeout inheritance
   - Truncate results to max length
   - Return SubAgentQueryResult format

5. `packages/gateway/src/index.ts`
   - Generate and store `CLAW_INTERNAL_TOKEN` on startup (if not in env)
   - Pass internal token to server options
   - Make token available to ClaudeClient for MCP server deployment

## Security Considerations

1. **Internal token isolation**: `CLAW_INTERNAL_TOKEN` is never exposed to external clients or in agent CLAUDE.md files
2. **Agent ID validation**: Sub-agent IDs must match existing agents in `agents/` directory (validated by agent-loader)
3. **Timeout enforcement**: Sub-agents cannot exceed remaining parent timeout
4. **Result truncation**: Prevents memory exhaustion from large sub-agent results
5. **Session isolation**: Sub-agents cannot access parent agent's session history

## Performance Considerations

1. **Sub-agent overhead**: Each sub-agent call adds ~1-2s startup overhead (Claude CLI spawn)
2. **Timeout budget**: Orchestrators need generous timeouts (10min recommended) to allow 2-3 sub-agent calls
3. **Concurrency**: Sub-agent queries count against agent concurrency limits (default 3)
4. **Memory isolation**: Fresh sessions prevent context pollution but mean no cross-agent memory

## Example Use Cases

### Multi-stage analysis

```yaml
# agents/ops-orchestrator/config.yaml
available_agents:
  - id: cost-analyzer
    description: "Analyze AWS costs and identify optimization opportunities"
  - id: security-scanner
    description: "Scan infrastructure for security vulnerabilities"
  - id: report-generator
    description: "Generate executive summary reports from analysis data"
```

Orchestrator workflow:
1. Call cost-analyzer with user query
2. Call security-scanner in parallel
3. Aggregate results
4. Call report-generator with findings
5. Return formatted report to user

### Domain routing

```yaml
# agents/enterprise-assistant/config.yaml
available_agents:
  - id: hr-assistant
    description: "Answer HR policy questions, benefits, leave requests"
  - id: it-helpdesk
    description: "Troubleshoot technical issues, software support"
  - id: finance-assistant
    description: "Expense reports, budget queries, financial policies"
```

Orchestrator workflow:
1. Classify user query by domain
2. Route to appropriate specialist agent
3. Return specialist response

## Future Enhancements

1. **Streaming sub-agent results**: Return partial results as they arrive (requires MCP streaming support)
2. **Sub-agent result caching**: Cache identical queries within parent timeout window
3. **Parallel sub-agent calls**: Allow orchestrator to invoke multiple sub-agents concurrently (requires MCP async tool support)
4. **Sub-agent context sharing**: Optional mode to share session history between parent and sub-agents (use with caution)
5. **Result format negotiation**: Allow orchestrator to request JSON or structured data from sub-agents
