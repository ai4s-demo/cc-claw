import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '@claw/shared';
import { ToolTemplate, ToolTemplateType, RestApiToolConfig, DatabaseToolConfig, ShellScriptToolConfig } from './types';
import { generateMcpServer } from './generator';

const log = new Logger('tool-template-manager');

interface McpServerEntry {
  command: string;
  args: string[];
}

interface McpConfig {
  mcpServers: Record<string, McpServerEntry>;
}

export class ToolTemplateManager {
  constructor() {
    log.info('ToolTemplateManager initialized');
  }

  /**
   * Scan an agent directory for tools/*.yaml files and parse them into ToolTemplates.
   */
  loadTemplates(agentDir: string): ToolTemplate[] {
    const toolsDir = path.join(agentDir, 'tools');
    if (!fs.existsSync(toolsDir)) {
      log.debug('No tools/ directory found', { agentDir });
      return [];
    }

    const entries = fs.readdirSync(toolsDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
    log.info('Scanning tool templates', { agentDir, templateCount: entries.length });

    const templates: ToolTemplate[] = [];
    for (const file of entries) {
      const filePath = path.join(toolsDir, file);
      try {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const template = this.parseToolTemplate(raw, filePath);
        templates.push(template);
        log.info('Tool template loaded', {
          name: template.name,
          type: template.type,
          filePath,
          sizeBytes: raw.length,
        });
      } catch (err) {
        log.error('Failed to parse tool template', { filePath, error: String(err) });
      }
    }

    return templates;
  }

  /**
   * Generate the Python MCP server script, write it to workDir, and update mcp.json.
   */
  deployTool(template: ToolTemplate, workDir: string): void {
    const scriptContent = generateMcpServer(template);
    const scriptName = `${template.name}-mcp.py`;
    const toolsDir = path.join(workDir, 'generated-tools');
    fs.mkdirSync(toolsDir, { recursive: true });

    const scriptPath = path.join(toolsDir, scriptName);
    fs.writeFileSync(scriptPath, scriptContent, 'utf-8');
    fs.chmodSync(scriptPath, '755');

    log.info('Tool script deployed', {
      name: template.name,
      scriptPath,
      sizeBytes: scriptContent.length,
    });

    this.updateMcpConfig(workDir, template.name, scriptPath);
  }

  /**
   * Remove a deployed tool's script and its entry from mcp.json.
   */
  undeployTool(name: string, workDir: string): void {
    const scriptName = `${name}-mcp.py`;
    const scriptPath = path.join(workDir, 'generated-tools', scriptName);

    if (fs.existsSync(scriptPath)) {
      fs.unlinkSync(scriptPath);
      log.info('Tool script removed', { name, scriptPath });
    }

    this.removeMcpConfigEntry(workDir, name);
  }

  /**
   * Deploy all tool templates found in agentDir to workDir.
   * Also deploys shared tools referenced in sharedToolPaths.
   */
  deployTools(agentDir: string, workDir: string, sharedToolPaths?: Map<string, string>): void {
    const templates = this.loadTemplates(agentDir);

    // Load shared tool templates
    const sharedTemplates: ToolTemplate[] = [];
    if (sharedToolPaths) {
      for (const [name, filePath] of sharedToolPaths) {
        try {
          const raw = fs.readFileSync(filePath, 'utf-8');
          const template = this.parseToolTemplate(raw, filePath);
          // Only add if not overridden by agent-private tool
          if (!templates.find(t => t.name === template.name)) {
            sharedTemplates.push(template);
          } else {
            log.info('Shared tool overridden by agent-private tool', { name });
          }
        } catch (err) {
          log.error('Failed to load shared tool', { name, filePath, error: String(err) });
        }
      }
    }

    const allTemplates = [...templates, ...sharedTemplates];
    if (allTemplates.length === 0) {
      log.debug('No tool templates to deploy', { agentDir });
      return;
    }

    log.info('Deploying tool templates', {
      agentDir,
      workDir,
      privateCount: templates.length,
      sharedCount: sharedTemplates.length,
      templateNames: allTemplates.map((t) => t.name),
    });

    for (const template of allTemplates) {
      this.deployTool(template, workDir);
    }

    log.info('All tool templates deployed', { count: allTemplates.length });
  }

  private parseToolTemplate(raw: string, filePath: string): ToolTemplate {
    // Extract only top-level (zero-indent) key:value pairs.
    // parseSimpleYaml is flat and doesn't respect indentation, so nested
    // fields like `auth.type: none` would overwrite the top-level `type`.
    const values: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const trimmed = line.trimEnd();
      if (!trimmed || trimmed.startsWith('#')) continue;
      // Only match lines with no leading whitespace (top-level)
      if (trimmed.length > 0 && trimmed[0] !== ' ' && trimmed[0] !== '\t') {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx === -1) continue;
        const key = trimmed.slice(0, colonIdx).trim();
        let val = trimmed.slice(colonIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (val) values[key] = val;
      }
    }

    const name = values.name;
    const type = values.type as ToolTemplateType;

    if (!name) throw new Error(`Missing 'name' in ${filePath}`);
    if (!type) throw new Error(`Missing 'type' in ${filePath}`);
    if (!['rest-api', 'database', 'shell-script'].includes(type)) {
      throw new Error(`Invalid type '${type}' in ${filePath}`);
    }

    // For the nested config, we need to parse YAML more carefully.
    // Since parseSimpleYaml is flat-only, we do a basic structured parse here.
    const config = this.parseNestedYamlConfig(raw, type);

    return { name, type, config };
  }

  /**
   * Basic structured YAML parser for tool template configs.
   * Handles the specific nested structures we need (endpoints, queries, scripts).
   */
  private parseNestedYamlConfig(raw: string, type: ToolTemplateType): ToolTemplate['config'] {
    const lines = raw.split('\n');

    switch (type) {
      case 'rest-api':
        return this.parseRestApiConfig(lines);
      case 'database':
        return this.parseDatabaseConfig(lines);
      case 'shell-script':
        return this.parseShellScriptConfig(lines);
      default:
        throw new Error(`Unknown type: ${type}`);
    }
  }

  private parseRestApiConfig(lines: string[]): RestApiToolConfig {
    let baseUrl = '';
    let authType: 'none' | 'bearer' | 'api-key' = 'none';
    let authToken = '';
    const endpoints: RestApiToolConfig['endpoints'] = [];

    let inConfig = false;
    let inAuth = false;
    let inEndpoints = false;
    let currentEndpoint: Record<string, string | string[]> | null = null;

    for (const line of lines) {
      const trimmed = line.trimEnd();
      const stripped = trimmed.trim();
      if (!stripped || stripped.startsWith('#')) continue;

      const indent = trimmed.length - trimmed.trimStart().length;

      if (stripped === 'config:') { inConfig = true; continue; }
      if (!inConfig) continue;

      if (indent <= 0 && stripped !== 'config:') { inConfig = false; continue; }

      if (stripped.startsWith('baseUrl:')) {
        baseUrl = stripped.split(':').slice(1).join(':').trim();
        continue;
      }
      if (stripped === 'auth:') { inAuth = true; inEndpoints = false; continue; }
      if (stripped === 'endpoints:') { inEndpoints = true; inAuth = false; continue; }

      if (inAuth) {
        if (stripped.startsWith('type:')) authType = stripped.split(':').slice(1).join(':').trim() as typeof authType;
        if (stripped.startsWith('token:')) authToken = stripped.split(':').slice(1).join(':').trim();
      }

      if (inEndpoints) {
        if (stripped.startsWith('- name:')) {
          if (currentEndpoint) {
            endpoints.push(this.finalizeEndpoint(currentEndpoint));
          }
          currentEndpoint = { name: stripped.replace('- name:', '').trim() };
          continue;
        }
        if (currentEndpoint) {
          if (stripped.startsWith('method:')) currentEndpoint.method = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('path:')) currentEndpoint.path = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('description:')) currentEndpoint.description = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('params:')) {
            const paramsStr = stripped.split(':').slice(1).join(':').trim();
            if (paramsStr.startsWith('[') && paramsStr.endsWith(']')) {
              currentEndpoint.params = paramsStr.slice(1, -1).split(',').map((p) => p.trim());
            }
          }
        }
      }
    }
    if (currentEndpoint) endpoints.push(this.finalizeEndpoint(currentEndpoint));

    return {
      baseUrl,
      auth: { type: authType as 'none' | 'bearer' | 'api-key', token: authToken || undefined },
      endpoints,
    };
  }

  private finalizeEndpoint(ep: Record<string, string | string[]>): RestApiToolConfig['endpoints'][number] {
    return {
      name: (ep.name as string) || '',
      method: ((ep.method as string) || 'GET') as RestApiToolConfig['endpoints'][number]['method'],
      path: (ep.path as string) || '/',
      params: (ep.params as string[]) || [],
      description: (ep.description as string) || '',
    };
  }

  private parseDatabaseConfig(lines: string[]): DatabaseToolConfig {
    let engine: DatabaseToolConfig['engine'] = 'postgres';
    let connectionString = '';
    const queries: DatabaseToolConfig['queries'] = [];

    let inConfig = false;
    let inQueries = false;
    let currentQuery: Record<string, string | string[]> | null = null;

    for (const line of lines) {
      const trimmed = line.trimEnd();
      const stripped = trimmed.trim();
      if (!stripped || stripped.startsWith('#')) continue;

      if (stripped === 'config:') { inConfig = true; continue; }
      if (!inConfig) continue;

      if (stripped.startsWith('engine:')) { engine = stripped.split(':').slice(1).join(':').trim() as typeof engine; continue; }
      if (stripped.startsWith('connectionString:')) { connectionString = stripped.split(':').slice(1).join(':').trim(); continue; }
      if (stripped === 'queries:') { inQueries = true; continue; }

      if (inQueries) {
        if (stripped.startsWith('- name:')) {
          if (currentQuery) {
            queries.push({
              name: (currentQuery.name as string) || '',
              sql: (currentQuery.sql as string) || '',
              params: (currentQuery.params as string[]) || [],
              description: (currentQuery.description as string) || '',
            });
          }
          currentQuery = { name: stripped.replace('- name:', '').trim() };
          continue;
        }
        if (currentQuery) {
          if (stripped.startsWith('sql:')) currentQuery.sql = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('description:')) currentQuery.description = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('params:')) {
            const paramsStr = stripped.split(':').slice(1).join(':').trim();
            if (paramsStr.startsWith('[') && paramsStr.endsWith(']')) {
              currentQuery.params = paramsStr.slice(1, -1).split(',').map((p) => p.trim());
            }
          }
        }
      }
    }
    if (currentQuery) {
      queries.push({
        name: (currentQuery.name as string) || '',
        sql: (currentQuery.sql as string) || '',
        params: (currentQuery.params as string[]) || [],
        description: (currentQuery.description as string) || '',
      });
    }

    return {
      engine: engine as 'postgres' | 'mysql' | 'dynamodb',
      connectionString,
      queries,
    };
  }

  private parseShellScriptConfig(lines: string[]): ShellScriptToolConfig {
    const scripts: ShellScriptToolConfig['scripts'] = [];

    let inConfig = false;
    let inScripts = false;
    let currentScript: Record<string, string | string[] | number> | null = null;

    for (const line of lines) {
      const trimmed = line.trimEnd();
      const stripped = trimmed.trim();
      if (!stripped || stripped.startsWith('#')) continue;

      if (stripped === 'config:') { inConfig = true; continue; }
      if (!inConfig) continue;

      if (stripped === 'scripts:') { inScripts = true; continue; }

      if (inScripts) {
        if (stripped.startsWith('- name:')) {
          if (currentScript) {
            scripts.push({
              name: (currentScript.name as string) || '',
              command: (currentScript.command as string) || '',
              args: (currentScript.args as string[]) || [],
              description: (currentScript.description as string) || '',
              timeout: currentScript.timeout as number | undefined,
            });
          }
          currentScript = { name: stripped.replace('- name:', '').trim() };
          continue;
        }
        if (currentScript) {
          if (stripped.startsWith('command:')) currentScript.command = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('description:')) currentScript.description = stripped.split(':').slice(1).join(':').trim();
          if (stripped.startsWith('timeout:')) currentScript.timeout = parseInt(stripped.split(':').slice(1).join(':').trim(), 10);
          if (stripped.startsWith('args:')) {
            const argsStr = stripped.split(':').slice(1).join(':').trim();
            if (argsStr.startsWith('[') && argsStr.endsWith(']')) {
              currentScript.args = argsStr.slice(1, -1).split(',').map((a) => a.trim());
            }
          }
        }
      }
    }
    if (currentScript) {
      scripts.push({
        name: (currentScript.name as string) || '',
        command: (currentScript.command as string) || '',
        args: (currentScript.args as string[]) || [],
        description: (currentScript.description as string) || '',
        timeout: currentScript.timeout as number | undefined,
      });
    }

    return { scripts };
  }

  private updateMcpConfig(workDir: string, toolName: string, scriptPath: string): void {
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

    config.mcpServers[toolName] = {
      command: 'python3',
      args: [scriptPath],
    };

    fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2), 'utf-8');
    log.info('MCP config updated', { mcpPath, toolName, scriptPath });
  }

  private removeMcpConfigEntry(workDir: string, toolName: string): void {
    const mcpPath = path.join(workDir, 'config', 'mcp.json');
    if (!fs.existsSync(mcpPath)) return;

    try {
      const config: McpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      if (config.mcpServers && config.mcpServers[toolName]) {
        delete config.mcpServers[toolName];
        fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2), 'utf-8');
        log.info('MCP config entry removed', { mcpPath, toolName });
      }
    } catch (err) {
      log.error('Failed to update mcp.json for removal', { mcpPath, error: String(err) });
    }
  }
}
