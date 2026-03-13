import * as fs from 'fs';
import * as path from 'path';
import { Logger, AvailableAgent } from '@claw/shared';
import { generateAgentMcpServer, AgentMcpContext } from './generator';

const log = new Logger('agent-template-manager');

interface McpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

interface McpConfig {
  mcpServers: Record<string, McpServerEntry>;
}

export class AgentTemplateManager {
  constructor() {
    log.info('AgentTemplateManager initialized');
  }

  /**
   * Deploy agent tools to workDir as an MCP server.
   * Generates a Node.js MCP server script and updates mcp.json.
   */
  deployAgentTools(
    availableAgents: AvailableAgent[],
    workDir: string,
    context: AgentMcpContext,
  ): void {
    if (availableAgents.length === 0) {
      log.debug('No available agents to deploy', { workDir });
      return;
    }

    log.info('Deploying agent tools', {
      workDir,
      agentCount: availableAgents.length,
      agentIds: availableAgents.map((a) => a.id),
      parentAgentId: context.parentAgentId,
    });

    // Generate MCP server script
    const scriptContent = generateAgentMcpServer(availableAgents, context);
    const scriptName = 'agent-orchestrator-mcp.js';
    const toolsDir = path.join(workDir, 'generated-tools');
    fs.mkdirSync(toolsDir, { recursive: true });

    const scriptPath = path.join(toolsDir, scriptName);
    fs.writeFileSync(scriptPath, scriptContent, 'utf-8');
    fs.chmodSync(scriptPath, '755');

    log.info('Agent MCP server script deployed', {
      scriptPath,
      sizeBytes: scriptContent.length,
      agentCount: availableAgents.length,
    });

    // Update mcp.json to register the server
    this.updateMcpConfig(workDir, scriptPath, context);
  }

  /**
   * Remove agent orchestration MCP server from workDir.
   */
  undeployAgentTools(workDir: string): void {
    const scriptName = 'agent-orchestrator-mcp.js';
    const scriptPath = path.join(workDir, 'generated-tools', scriptName);

    if (fs.existsSync(scriptPath)) {
      fs.unlinkSync(scriptPath);
      log.info('Agent MCP server script removed', { scriptPath });
    }

    this.removeMcpConfigEntry(workDir);
  }

  private updateMcpConfig(workDir: string, scriptPath: string, context: AgentMcpContext): void {
    const configDir = path.join(workDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    const mcpPath = path.join(configDir, 'mcp.json');

    let config: McpConfig = { mcpServers: {} };
    if (fs.existsSync(mcpPath)) {
      try {
        config = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
        if (!config.mcpServers) config.mcpServers = {};
      } catch {
        log.warn('Failed to parse existing mcp.json, starting fresh', { mcpPath });
        config = { mcpServers: {} };
      }
    }

    // Add agent orchestrator MCP server with environment variables
    config.mcpServers['agent-orchestrator'] = {
      command: 'node',
      args: [scriptPath],
      env: {
        CLAW_INTERNAL_TOKEN: context.internalToken,
        PARENT_AGENT_ID: context.parentAgentId,
        PARENT_USER_ID: context.userId,
        PARENT_PLATFORM: context.platform,
        REMAINING_TIMEOUT_MS: String(context.remainingTimeoutMs),
      },
    };

    fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2), 'utf-8');
    log.info('MCP config updated with agent orchestrator', {
      mcpPath,
      scriptPath,
      parentAgentId: context.parentAgentId,
    });
  }

  private removeMcpConfigEntry(workDir: string): void {
    const mcpPath = path.join(workDir, 'config', 'mcp.json');
    if (!fs.existsSync(mcpPath)) return;

    try {
      const config: McpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      if (config.mcpServers && config.mcpServers['agent-orchestrator']) {
        delete config.mcpServers['agent-orchestrator'];
        fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2), 'utf-8');
        log.info('Agent orchestrator MCP config entry removed', { mcpPath });
      }
    } catch (err) {
      log.error('Failed to update mcp.json for removal', { mcpPath, error: String(err) });
    }
  }
}
