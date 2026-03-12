import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ToolTemplateManager } from '../src/tool-templates/manager';
import { generateMcpServer } from '../src/tool-templates/generator';
import type { ToolTemplate, RestApiToolConfig, DatabaseToolConfig, ShellScriptToolConfig } from '../src/tool-templates/types';

describe('Tool Templates', () => {
  let tmpDir: string;

  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-tool-test-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('YAML template parsing', () => {
    it('parses a rest-api template from YAML', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'my-api.yaml'), [
        'name: my-api',
        'type: rest-api',
        'config:',
        '  baseUrl: https://api.example.com',
        '  auth:',
        '    type: bearer',
        '    token: test-token-123',
        '  endpoints:',
        '    - name: get_items',
        '      method: GET',
        '      path: /items',
        '      params: [category, limit]',
        '      description: Get items by category',
        '    - name: create_item',
        '      method: POST',
        '      path: /items',
        '      description: Create a new item',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);

      expect(templates).toHaveLength(1);
      expect(templates[0].name).toBe('my-api');
      expect(templates[0].type).toBe('rest-api');

      const config = templates[0].config as RestApiToolConfig;
      expect(config.baseUrl).toBe('https://api.example.com');
      expect(config.auth.type).toBe('bearer');
      expect(config.auth.token).toBe('test-token-123');
      expect(config.endpoints).toHaveLength(2);
      expect(config.endpoints[0].name).toBe('get_items');
      expect(config.endpoints[0].method).toBe('GET');
      expect(config.endpoints[0].path).toBe('/items');
      expect(config.endpoints[0].params).toEqual(['category', 'limit']);
      expect(config.endpoints[1].name).toBe('create_item');
      expect(config.endpoints[1].method).toBe('POST');
    });

    it('parses a database template from YAML', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'db-tool.yaml'), [
        'name: db-tool',
        'type: database',
        'config:',
        '  engine: postgres',
        '  connectionString: postgresql://localhost:5432/mydb',
        '  queries:',
        '    - name: list_users',
        '      sql: SELECT * FROM users WHERE role = $1',
        '      params: [role]',
        '      description: List users by role',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);

      expect(templates).toHaveLength(1);
      expect(templates[0].type).toBe('database');
      const config = templates[0].config as DatabaseToolConfig;
      expect(config.engine).toBe('postgres');
      expect(config.connectionString).toContain('postgresql');
      expect(config.queries).toHaveLength(1);
      expect(config.queries[0].name).toBe('list_users');
      expect(config.queries[0].params).toEqual(['role']);
    });

    it('parses a shell-script template from YAML', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'shell-tool.yaml'), [
        'name: shell-tool',
        'type: shell-script',
        'config:',
        '  scripts:',
        '    - name: list_files',
        '      command: ls -la',
        '      description: List directory contents',
        '      timeout: 10',
        '    - name: disk_usage',
        '      command: df -h',
        '      args: [mount_point]',
        '      description: Check disk usage',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);

      expect(templates).toHaveLength(1);
      expect(templates[0].type).toBe('shell-script');
      const config = templates[0].config as ShellScriptToolConfig;
      expect(config.scripts).toHaveLength(2);
      expect(config.scripts[0].name).toBe('list_files');
      expect(config.scripts[0].timeout).toBe(10);
      expect(config.scripts[1].args).toEqual(['mount_point']);
    });

    it('returns empty array when no tools/ directory exists', () => {
      const agentDir = path.join(tmpDir, 'empty-agent');
      fs.mkdirSync(agentDir, { recursive: true });

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);
      expect(templates).toEqual([]);
    });

    it('skips non-yaml files in tools/ directory', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'readme.txt'), 'not a yaml');
      fs.writeFileSync(path.join(toolsDir, 'tool.yaml'), [
        'name: real-tool',
        'type: shell-script',
        'config:',
        '  scripts:',
        '    - name: hello',
        '      command: echo hello',
        '      description: Say hello',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);
      expect(templates).toHaveLength(1);
      expect(templates[0].name).toBe('real-tool');
    });

    it('handles invalid template gracefully (missing name)', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'bad.yaml'), [
        'type: rest-api',
        'config:',
        '  baseUrl: https://example.com',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);
      expect(templates).toHaveLength(0);
    });

    it('handles invalid template type', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'bad.yaml'), [
        'name: bad-tool',
        'type: unknown-type',
        'config:',
        '  foo: bar',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      const templates = manager.loadTemplates(agentDir);
      expect(templates).toHaveLength(0);
    });
  });

  describe('Python MCP server generation', () => {
    it('generates a rest-api MCP server with FastMCP imports', () => {
      const template: ToolTemplate = {
        name: 'test-api',
        type: 'rest-api',
        config: {
          baseUrl: 'https://api.example.com',
          auth: { type: 'none' },
          endpoints: [
            { name: 'get_data', method: 'GET', path: '/data', params: ['id'], description: 'Get data by ID' },
          ],
        } as RestApiToolConfig,
      };

      const output = generateMcpServer(template);
      expect(output).toContain('from fastmcp import FastMCP');
      expect(output).toContain('import urllib.request');
      expect(output).toContain('def get_data(');
      expect(output).toContain('FastMCP("test_api")');
      expect(output).toContain('BASE_URL = "https://api.example.com"');
      expect(output).toContain('@mcp.tool()');
      expect(output).toContain('mcp.run(transport="stdio")');
    });

    it('generates bearer auth headers for rest-api', () => {
      const template: ToolTemplate = {
        name: 'auth-api',
        type: 'rest-api',
        config: {
          baseUrl: 'https://secure.example.com',
          auth: { type: 'bearer', token: 'my-secret-token' },
          endpoints: [
            { name: 'get_secure', method: 'GET', path: '/secure', description: 'Get secure data' },
          ],
        } as RestApiToolConfig,
      };

      const output = generateMcpServer(template);
      expect(output).toContain('Bearer my-secret-token');
    });

    it('generates a database MCP server with psycopg2 for postgres', () => {
      const template: ToolTemplate = {
        name: 'pg-tool',
        type: 'database',
        config: {
          engine: 'postgres',
          connectionString: 'postgresql://localhost/test',
          queries: [
            { name: 'get_users', sql: 'SELECT * FROM users', description: 'List users' },
          ],
        } as DatabaseToolConfig,
      };

      const output = generateMcpServer(template);
      expect(output).toContain('from fastmcp import FastMCP');
      expect(output).toContain('import psycopg2');
      expect(output).toContain('def get_users(');
      expect(output).toContain('@mcp.tool()');
    });

    it('generates a shell-script MCP server with subprocess', () => {
      const template: ToolTemplate = {
        name: 'shell-tool',
        type: 'shell-script',
        config: {
          scripts: [
            { name: 'run_ls', command: 'ls -la', description: 'List files', timeout: 15 },
          ],
        } as ShellScriptToolConfig,
      };

      const output = generateMcpServer(template);
      expect(output).toContain('from fastmcp import FastMCP');
      expect(output).toContain('import subprocess');
      expect(output).toContain('def run_ls(');
      expect(output).toContain('timeout=15');
    });

    it('throws on unknown template type', () => {
      const template = {
        name: 'bad',
        type: 'unknown' as any,
        config: {},
      };

      expect(() => generateMcpServer(template as ToolTemplate)).toThrow('Unknown tool template type');
    });
  });

  describe('ToolTemplateManager deploy/undeploy', () => {
    it('deploy generates files and updates mcp.json', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const template: ToolTemplate = {
        name: 'my-tool',
        type: 'shell-script',
        config: {
          scripts: [
            { name: 'hello', command: 'echo hello', description: 'Say hello' },
          ],
        } as ShellScriptToolConfig,
      };

      const manager = new ToolTemplateManager();
      manager.deployTool(template, workDir);

      // Verify script file was created
      const scriptPath = path.join(workDir, 'generated-tools', 'my-tool-mcp.py');
      expect(fs.existsSync(scriptPath)).toBe(true);
      const scriptContent = fs.readFileSync(scriptPath, 'utf-8');
      expect(scriptContent).toContain('from fastmcp import FastMCP');
      expect(scriptContent).toContain('def hello(');

      // Verify mcp.json was updated
      const mcpPath = path.join(workDir, 'config', 'mcp.json');
      expect(fs.existsSync(mcpPath)).toBe(true);
      const mcpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      expect(mcpConfig.mcpServers['my-tool']).toBeDefined();
      expect(mcpConfig.mcpServers['my-tool'].command).toBe('python3');
      expect(mcpConfig.mcpServers['my-tool'].args).toContain(scriptPath);
    });

    it('deploy merges into existing mcp.json', () => {
      const workDir = path.join(tmpDir, 'work');
      const configDir = path.join(workDir, 'config');
      fs.mkdirSync(configDir, { recursive: true });

      // Pre-existing mcp.json
      fs.writeFileSync(path.join(configDir, 'mcp.json'), JSON.stringify({
        mcpServers: {
          'existing-server': { command: 'node', args: ['server.js'] },
        },
      }));

      const template: ToolTemplate = {
        name: 'new-tool',
        type: 'shell-script',
        config: {
          scripts: [{ name: 'test', command: 'echo test', description: 'Test' }],
        } as ShellScriptToolConfig,
      };

      const manager = new ToolTemplateManager();
      manager.deployTool(template, workDir);

      const mcpConfig = JSON.parse(fs.readFileSync(path.join(configDir, 'mcp.json'), 'utf-8'));
      expect(mcpConfig.mcpServers['existing-server']).toBeDefined();
      expect(mcpConfig.mcpServers['new-tool']).toBeDefined();
    });

    it('undeploy removes files and cleans mcp.json', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const template: ToolTemplate = {
        name: 'removable-tool',
        type: 'shell-script',
        config: {
          scripts: [{ name: 'test', command: 'echo test', description: 'Test' }],
        } as ShellScriptToolConfig,
      };

      const manager = new ToolTemplateManager();
      manager.deployTool(template, workDir);

      // Verify deployed
      const scriptPath = path.join(workDir, 'generated-tools', 'removable-tool-mcp.py');
      expect(fs.existsSync(scriptPath)).toBe(true);

      // Undeploy
      manager.undeployTool('removable-tool', workDir);

      // Verify script removed
      expect(fs.existsSync(scriptPath)).toBe(false);

      // Verify mcp.json entry removed
      const mcpConfig = JSON.parse(
        fs.readFileSync(path.join(workDir, 'config', 'mcp.json'), 'utf-8'),
      );
      expect(mcpConfig.mcpServers['removable-tool']).toBeUndefined();
    });

    it('undeploy is safe when tool does not exist', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const manager = new ToolTemplateManager();
      // Should not throw
      expect(() => manager.undeployTool('nonexistent', workDir)).not.toThrow();
    });

    it('deployTools scans agentDir and deploys all templates', () => {
      const agentDir = path.join(tmpDir, 'agent');
      const toolsDir = path.join(agentDir, 'tools');
      fs.mkdirSync(toolsDir, { recursive: true });
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      fs.writeFileSync(path.join(toolsDir, 'tool-a.yaml'), [
        'name: tool-a',
        'type: shell-script',
        'config:',
        '  scripts:',
        '    - name: hello_a',
        '      command: echo a',
        '      description: Say A',
      ].join('\n'));
      fs.writeFileSync(path.join(toolsDir, 'tool-b.yaml'), [
        'name: tool-b',
        'type: shell-script',
        'config:',
        '  scripts:',
        '    - name: hello_b',
        '      command: echo b',
        '      description: Say B',
      ].join('\n'));

      const manager = new ToolTemplateManager();
      manager.deployTools(agentDir, workDir);

      expect(fs.existsSync(path.join(workDir, 'generated-tools', 'tool-a-mcp.py'))).toBe(true);
      expect(fs.existsSync(path.join(workDir, 'generated-tools', 'tool-b-mcp.py'))).toBe(true);

      const mcpConfig = JSON.parse(
        fs.readFileSync(path.join(workDir, 'config', 'mcp.json'), 'utf-8'),
      );
      expect(mcpConfig.mcpServers['tool-a']).toBeDefined();
      expect(mcpConfig.mcpServers['tool-b']).toBeDefined();
    });
  });

  describe('environment variable substitution in configs', () => {
    it('generates server with auth token from template config', () => {
      const template: ToolTemplate = {
        name: 'env-api',
        type: 'rest-api',
        config: {
          baseUrl: 'https://api.example.com',
          auth: { type: 'api-key', token: 'my-api-key', headerName: 'X-Custom-Key' },
          endpoints: [
            { name: 'fetch', method: 'GET', path: '/data', description: 'Fetch data' },
          ],
        } as RestApiToolConfig,
      };

      const output = generateMcpServer(template);
      expect(output).toContain('X-Custom-Key');
      expect(output).toContain('my-api-key');
    });
  });
});
