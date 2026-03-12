import * as fs from 'fs';
import * as path from 'path';
import { Logger, AgentConfig, parseSimpleYaml } from '@claw/shared';

const log = new Logger('agent-loader');

/**
 * Scan a base directory for agent directories and load their configs.
 *
 * Expected structure per agent:
 *   agents/<agent-name>/
 *     config.yaml   (required)
 *     CLAUDE.md     (required)
 *     knowledge/    (optional)
 *     skills/       (optional)
 *     scripts/      (optional)
 *     mcp.json      (optional)
 */
export function loadAgents(agentsBaseDir: string): Map<string, AgentConfig> {
  const agents = new Map<string, AgentConfig>();

  if (!fs.existsSync(agentsBaseDir)) {
    log.warn('Agents directory does not exist', { agentsBaseDir });
    return agents;
  }

  const entries = fs.readdirSync(agentsBaseDir, { withFileTypes: true });
  const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('_'));

  log.info('Scanning for agents', { agentsBaseDir, candidateDirs: dirs.length });

  for (const dir of dirs) {
    const agentDir = path.join(agentsBaseDir, dir.name);
    const config = loadAgentConfig(agentDir, dir.name);
    if (config) {
      agents.set(config.name, config);
      log.info('Agent loaded', {
        agentId: config.name,
        model: config.model,
        timeoutMs: config.timeoutMs,
        workDir: config.workDir,
      });
    }
  }

  log.info('Agent loading complete', { totalAgents: agents.size });
  return agents;
}

/**
 * Reload a single agent config from disk into an existing agents map.
 * If the agent directory no longer exists or is invalid, removes it from the map.
 */
export function reloadAgent(agentsBaseDir: string, agentId: string, agents: Map<string, AgentConfig>): void {
  const agentDir = path.join(agentsBaseDir, agentId);

  if (!fs.existsSync(agentDir)) {
    log.info('Agent directory removed, unloading', { agentId });
    agents.delete(agentId);
    return;
  }

  const config = loadAgentConfig(agentDir, agentId);
  if (config) {
    agents.set(config.name, config);
    log.info('Agent reloaded', { agentId: config.name, model: config.model });
  } else {
    log.warn('Agent reload failed, removing from map', { agentId });
    agents.delete(agentId);
  }
}

function loadAgentConfig(agentDir: string, dirName: string): AgentConfig | null {
  const configPath = path.join(agentDir, 'config.yaml');
  const claudeMdPath = path.join(agentDir, 'CLAUDE.md');

  // Validate required files
  if (!fs.existsSync(configPath)) {
    log.warn('Skipping agent: missing config.yaml', { agentDir });
    return null;
  }
  if (!fs.existsSync(claudeMdPath)) {
    log.warn('Skipping agent: missing CLAUDE.md', { agentDir });
    return null;
  }

  const raw = fs.readFileSync(configPath, 'utf-8');
  const values = parseSimpleYaml(raw);
  log.debug('Parsed agent config YAML', { agentDir, keys: Object.keys(values).length });

  const name = values.name || dirName;
  const config: AgentConfig = {
    name,
    model: values.model || process.env.ANTHROPIC_MODEL || 'us.anthropic.claude-sonnet-4-6-v1',
    allowedTools: values.allowed_tools || 'Bash(git*:deny),Read,Glob,Grep',
    timeoutMs: parseInt(values.timeout_ms || '300000', 10),
    workDir: values.work_dir || path.join(agentDir, '.work'),
    systemPrompt: values.system_prompt,
    mcpConfigPath: fs.existsSync(path.join(agentDir, 'mcp.json'))
      ? path.join(agentDir, 'mcp.json')
      : undefined,
    maxTurns: values.max_turns ? parseInt(values.max_turns, 10) : 20,
    dangerouslySkipPermissions: values.skip_permissions !== 'false',
  };

  log.debug('Parsed agent config', { agentDir, config });
  return config;
}

