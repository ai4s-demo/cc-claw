import { Logger, AvailableAgent } from '@claw/shared';

const log = new Logger('agent-template-generator');

export interface AgentMcpContext {
  /** Parent agent ID */
  parentAgentId: string;
  /** Original user ID */
  userId: string;
  /** Original platform */
  platform: string;
  /** Remaining timeout in ms */
  remainingTimeoutMs: number;
  /** Internal API token for authentication */
  internalToken: string;
  /** Gateway URL (default: http://localhost:8080) */
  gatewayUrl?: string;
}

/**
 * Generate a Node.js MCP server that exposes sub-agents as tools.
 * Each sub-agent becomes a tool that makes HTTP calls to /internal/agent-query.
 */
export function generateAgentMcpServer(
  availableAgents: AvailableAgent[],
  context: AgentMcpContext,
): string {
  log.info('Generating agent MCP server', {
    agentCount: availableAgents.length,
    parentAgentId: context.parentAgentId,
  });

  const gatewayUrl = context.gatewayUrl || 'http://localhost:8080';

  const tools = availableAgents
    .map((agent) => {
      const safeName = agent.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const safeDescription = escapeJsString(agent.description);

      return `
  mcp.tool({
    name: '${safeName}',
    description: '${safeDescription}',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Task or question for the agent' }
      },
      required: ['message']
    }
  }, async ({ message }) => {
    const response = await fetch('${gatewayUrl}/internal/agent-query', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': process.env.CLAW_INTERNAL_TOKEN
      },
      body: JSON.stringify({
        agentId: '${escapeJsString(agent.id)}',
        message,
        parentAgentId: process.env.PARENT_AGENT_ID,
        userId: process.env.PARENT_USER_ID,
        platform: process.env.PARENT_PLATFORM,
        timeoutMs: parseInt(process.env.REMAINING_TIMEOUT_MS || '300000', 10)
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      return \`Error calling ${escapeJsString(agent.id)}: \${response.status} \${errorText}\`;
    }

    const result = await response.json();
    return result.text || '(no response)';
  });
`;
    })
    .join('\n');

  return `#!/usr/bin/env node
/**
 * Auto-generated MCP server for agent orchestration.
 * Exposes sub-agents as tools for the orchestrator agent.
 * DO NOT EDIT MANUALLY - regenerated on each agent query.
 */

const { FastMCP } = require('fastmcp');

const mcp = new FastMCP('agent-orchestrator');

${tools}

mcp.run({ transport: 'stdio' });
`;
}

/**
 * Escape a string for safe embedding in a JavaScript string literal.
 */
function escapeJsString(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}
