import * as fs from 'fs';
import * as path from 'path';
import YAML from 'yaml';
import { Logger, AgentConfig, GuardrailConfig, GuardrailPattern, ViolationAction, MemoryConfig, OutputSchemaConfig, OutputSchema, parseSimpleYaml } from '@claw/shared';
import { parseFrontMatter } from './claudemd-builder';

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

  // Scan knowledge files and parse front-matter metadata
  const knowledgeDir = path.join(agentDir, 'knowledge');
  if (fs.existsSync(knowledgeDir) && fs.statSync(knowledgeDir).isDirectory()) {
    const mdFiles = fs.readdirSync(knowledgeDir).filter(f => f.endsWith('.md'));
    config.knowledgeFiles = mdFiles.map(fileName => {
      const filePath = path.join(knowledgeDir, fileName);
      const content = fs.readFileSync(filePath, 'utf-8');
      const fm = parseFrontMatter(content);
      const stat = fs.statSync(filePath);
      return {
        fileName,
        tier: fm?.tier ?? 2 as 1 | 2 | 3,
        summary: fm?.summary ?? '',
        keywords: fm?.keywords ?? [],
        sizeBytes: stat.size,
      };
    });
    log.debug('Knowledge files scanned', { agentDir, fileCount: config.knowledgeFiles.length });
  }

  // Parse guardrails section from config.yaml
  const guardrails = parseGuardrails(raw);
  if (guardrails) {
    config.guardrails = guardrails;
    log.debug('Guardrails parsed', { agentDir, mustContain: guardrails.outputMustContain.length, mustNotContain: guardrails.outputMustNotContain.length });
  }

  // Parse memory config from config.yaml
  const memoryConfig = parseMemoryConfig(raw);
  if (memoryConfig) {
    config.memory = memoryConfig;
    log.debug('Memory config parsed', { agentDir, enabled: memoryConfig.enabled });
  }

  // Parse output schema from config.yaml
  const outputSchemaConfig = loadOutputSchema(raw, values, agentDir);
  if (outputSchemaConfig) {
    config.outputSchema = outputSchemaConfig;
    log.debug('Output schema parsed', { agentDir, onViolation: outputSchemaConfig.onViolation });
  }

  // Parse available_agents section from config.yaml
  const availableAgents = parseAvailableAgents(raw);
  if (availableAgents && availableAgents.length > 0) {
    config.availableAgents = availableAgents;
    log.debug('Available agents parsed', { agentDir, count: availableAgents.length });
  }

  // Parse shared_tools section from config.yaml
  const sharedTools = parseSharedTools(raw);
  if (sharedTools && sharedTools.length > 0) {
    config.sharedTools = sharedTools;
    log.debug('Shared tools parsed', { agentDir, tools: sharedTools });
  }

  log.debug('Parsed agent config', { agentDir, config });
  return config;
}

function parseGuardrails(rawYaml: string): GuardrailConfig | undefined {
  const lines = rawYaml.split('\n');
  const guardrailStart = lines.findIndex(l => l.trim() === 'guardrails:');
  if (guardrailStart === -1) return undefined;

  // Extract indented block below "guardrails:"
  const block: string[] = [];
  for (let i = guardrailStart + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.match(/^\s/)) {
      block.push(line);
    } else {
      break;
    }
  }

  const config: GuardrailConfig = {
    outputMustContain: [],
    outputMustNotContain: [],
    maxResponseLength: 0,
    onViolation: 'warn',
  };

  let currentSection: 'must_contain' | 'must_not_contain' | null = null;
  let currentPattern: Partial<GuardrailPattern> | null = null;

  for (const line of block) {
    const trimmed = line.trim();
    if (trimmed === 'output_must_contain:') {
      currentSection = 'must_contain';
    } else if (trimmed === 'output_must_not_contain:') {
      currentSection = 'must_not_contain';
    } else if (trimmed.startsWith('max_response_length:')) {
      config.maxResponseLength = parseInt(trimmed.split(':')[1].trim(), 10) || 0;
    } else if (trimmed.startsWith('on_violation:')) {
      const val = trimmed.split(':')[1].trim() as ViolationAction;
      if (['warn', 'block', 'retry'].includes(val)) {
        config.onViolation = val;
      }
    } else if (trimmed.startsWith('- pattern:')) {
      // Flush previous pattern
      if (currentPattern?.pattern && currentSection) {
        const entry: GuardrailPattern = { pattern: currentPattern.pattern, message: currentPattern.message || '' };
        if (currentSection === 'must_contain') config.outputMustContain.push(entry);
        else config.outputMustNotContain.push(entry);
      }
      currentPattern = { pattern: extractQuotedValue(trimmed, 'pattern') };
    } else if (trimmed.startsWith('message:')) {
      if (currentPattern) {
        currentPattern.message = extractQuotedValue(trimmed, 'message');
      }
    }
  }

  // Flush last pattern
  if (currentPattern?.pattern && currentSection) {
    const entry: GuardrailPattern = { pattern: currentPattern.pattern, message: currentPattern.message || '' };
    if (currentSection === 'must_contain') config.outputMustContain.push(entry);
    else config.outputMustNotContain.push(entry);
  }

  return config;
}

function extractQuotedValue(line: string, key: string): string {
  const idx = line.indexOf(key + ':');
  if (idx === -1) return '';
  let val = line.slice(idx + key.length + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  return val;
}

function parseMemoryConfig(rawYaml: string): MemoryConfig | undefined {
  const lines = rawYaml.split('\n');
  const memoryStart = lines.findIndex(l => l.trim() === 'memory:');
  if (memoryStart === -1) return undefined;

  // Extract indented block below "memory:"
  const block: string[] = [];
  for (let i = memoryStart + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.match(/^\s/)) {
      block.push(line);
    } else {
      break;
    }
  }

  let enabled = false;
  let userContextMaxChars = 500;
  let agentNotesMaxChars = 1500;

  for (const line of block) {
    const trimmed = line.trim();
    if (trimmed.startsWith('enabled:')) {
      enabled = trimmed.split(':')[1].trim() === 'true';
    } else if (trimmed.startsWith('user_context_max_chars:')) {
      userContextMaxChars = parseInt(trimmed.split(':')[1].trim(), 10) || 500;
    } else if (trimmed.startsWith('agent_notes_max_chars:')) {
      agentNotesMaxChars = parseInt(trimmed.split(':')[1].trim(), 10) || 1500;
    }
  }

  if (!enabled) return undefined;

  return { enabled, userContextMaxChars, agentNotesMaxChars };
}

function parseAvailableAgents(rawYaml: string): import('@claw/shared').AvailableAgent[] | undefined {
  const lines = rawYaml.split('\n');
  const startIdx = lines.findIndex(l => l.trim() === 'available_agents:');
  if (startIdx === -1) return undefined;

  const agents: import('@claw/shared').AvailableAgent[] = [];
  let currentAgent: Partial<import('@claw/shared').AvailableAgent> | null = null;

  // Extract indented block below "available_agents:"
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Stop at next top-level key (no indentation)
    if (trimmed && !line.match(/^\s/)) {
      break;
    }

    if (!trimmed || trimmed.startsWith('#')) continue;

    // New agent entry
    if (trimmed.startsWith('- id:')) {
      // Save previous agent
      if (currentAgent?.id) {
        agents.push({
          id: currentAgent.id,
          description: currentAgent.description || '',
        });
      }
      currentAgent = { id: extractQuotedValue(trimmed, 'id') };
    } else if (currentAgent && trimmed.startsWith('description:')) {
      currentAgent.description = extractQuotedValue(trimmed, 'description');
    }
  }

  // Save last agent
  if (currentAgent?.id) {
    agents.push({
      id: currentAgent.id,
      description: currentAgent.description || '',
    });
  }

  return agents.length > 0 ? agents : undefined;
}

function parseSharedTools(rawYaml: string): string[] | undefined {
  const lines = rawYaml.split('\n');
  const startIdx = lines.findIndex(l => l.trim() === 'shared_tools:');
  if (startIdx === -1) return undefined;

  const tools: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Stop at next top-level key
    if (trimmed && !line.match(/^\s/)) break;
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('- ')) {
      let val = trimmed.slice(2).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) tools.push(val);
    }
  }

  return tools.length > 0 ? tools : undefined;
}

function loadOutputSchema(rawYaml: string, configData: any, agentDir: string): OutputSchemaConfig | undefined {
  // Check if output_schema is present in the raw YAML at all
  if (!rawYaml.includes('output_schema:')) {
    return undefined;
  }

  const rawSchemaValue = configData.output_schema;
  let schema: OutputSchema;

  // Check if it's a file reference (string path starting with '.')
  if (typeof rawSchemaValue === 'string' && rawSchemaValue.trim().startsWith('.')) {
    // File reference: ./schemas/output.json
    const schemaPath = path.resolve(agentDir, rawSchemaValue);

    // Security check: ensure schema file is within agent directory
    if (!schemaPath.startsWith(agentDir)) {
      log.error('Output schema file must be within agent directory', { agentDir, schemaPath });
      throw new Error('Schema file must be within agent directory');
    }

    if (!fs.existsSync(schemaPath)) {
      log.error('Output schema file not found', { agentDir, schemaPath });
      throw new Error(`Output schema file not found: ${rawSchemaValue}`);
    }
    const content = fs.readFileSync(schemaPath, 'utf-8');
    schema = JSON.parse(content) as OutputSchema;
  } else {
    // Inline schema - parse from raw YAML using yaml library
    // Note: parseSimpleYaml can't handle nested structures, so we always
    // parse inline schemas from the raw YAML using the yaml library
    const parsed = parseOutputSchemaInline(rawYaml);
    if (!parsed) return undefined;
    schema = parsed;
  }

  // Validate schema structure (basic sanity checks)
  if (!schema.type) {
    throw new Error('Output schema must have a "type" field');
  }

  return {
    schema,
    onViolation: configData.output_schema_on_violation || 'warn',
  };
}

function parseOutputSchemaInline(rawYaml: string): OutputSchema | undefined {
  const lines = rawYaml.split('\n');
  const startIdx = lines.findIndex(l => l.trim() === 'output_schema:');
  if (startIdx === -1) return undefined;

  // Extract indented block below "output_schema:"
  const block: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // Stop at next top-level key (no indentation)
    if (line.trim() && !line.match(/^\s/)) {
      break;
    }
    block.push(line);
  }

  // Convert YAML block to JSON by parsing structure
  const yamlBlock = block.join('\n');
  if (!yamlBlock.trim()) return undefined;

  try {
    // Use yaml library to parse the YAML block
    const parsed = YAML.parse(yamlBlock);
    return parsed as OutputSchema;
  } catch (err) {
    log.error('Failed to parse inline output_schema', { error: String(err) });
    return undefined;
  }
}


