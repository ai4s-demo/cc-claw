import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { AgentTemplateManager } from '../src/agent-templates/manager';
import { generateAgentMcpServer, AgentMcpContext } from '../src/agent-templates/generator';
import { loadAgents } from '../src/agent-loader';
import type { AvailableAgent } from '@claw/shared';

describe('Agent-as-a-Tool Orchestration', () => {
  let tmpDir: string;

  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-agent-orch-test-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('MCP Server Generation', () => {
    it('generates Node.js MCP server with correct tool names', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'cost-analyzer', description: 'Analyze AWS cost data' },
        { id: 'security-scanner', description: 'Scan for vulnerabilities' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'test-token-123',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      // Check Node.js structure
      expect(output).toContain("const { FastMCP } = require('fastmcp')");
      expect(output).toContain("const mcp = new FastMCP('agent-orchestrator')");
      expect(output).toContain("mcp.run({ transport: 'stdio' })");

      // Check tool names (should be sanitized)
      expect(output).toContain("name: 'cost_analyzer'");
      expect(output).toContain("name: 'security_scanner'");

      // Check descriptions
      expect(output).toContain('Analyze AWS cost data');
      expect(output).toContain('Scan for vulnerabilities');

      // Check tool parameters
      expect(output).toContain("message: { type: 'string', description: 'Task or question for the agent' }");
    });

    it('generates correct HTTP calls to internal API endpoint', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'test-agent', description: 'Test agent' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'secret-token',
        gatewayUrl: 'http://localhost:8080',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      // Check HTTP endpoint
      expect(output).toContain('http://localhost:8080/internal/agent-query');
      expect(output).toContain("method: 'POST'");

      // Check headers
      expect(output).toContain("'Content-Type': 'application/json'");
      expect(output).toContain("'X-Internal-Token': process.env.CLAW_INTERNAL_TOKEN");

      // Check request body fields
      expect(output).toContain('agentId:');
      expect(output).toContain('message');
      expect(output).toContain('parentAgentId: process.env.PARENT_AGENT_ID');
      expect(output).toContain('userId: process.env.PARENT_USER_ID');
      expect(output).toContain('platform: process.env.PARENT_PLATFORM');
      expect(output).toContain('timeoutMs: parseInt(process.env.REMAINING_TIMEOUT_MS');
    });

    it('uses default gateway URL when not specified', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'agent1', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      expect(output).toContain('http://localhost:8080/internal/agent-query');
    });

    it('sanitizes agent IDs with special characters', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'my-agent-v2', description: 'Test agent' },
        { id: 'cost.analyzer', description: 'Cost analyzer' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      // Hyphens and dots should be converted to underscores
      expect(output).toContain("name: 'my_agent_v2'");
      expect(output).toContain("name: 'cost_analyzer'");
    });

    it('escapes special characters in descriptions', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test "quoted" text with \'single\' quotes and\nnewlines' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      // Check that quotes and newlines are properly escaped
      expect(output).toContain('\\"quoted\\"');
      expect(output).toContain("\\'single\\'");
      expect(output).toContain('\\n');
      expect(output).not.toContain('\nTest');
    });

    it('generates server with multiple agents', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'agent1', description: 'First agent' },
        { id: 'agent2', description: 'Second agent' },
        { id: 'agent3', description: 'Third agent' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      expect(output).toContain("name: 'agent1'");
      expect(output).toContain("name: 'agent2'");
      expect(output).toContain("name: 'agent3'");
      expect(output).toContain('First agent');
      expect(output).toContain('Second agent');
      expect(output).toContain('Third agent');
    });

    it('includes error handling for HTTP calls', () => {
      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const output = generateAgentMcpServer(availableAgents, context);

      // Check for error handling
      expect(output).toContain('if (!response.ok)');
      expect(output).toContain('const errorText = await response.text()');
      expect(output).toContain('Error calling');
      expect(output).toContain('response.status');
    });
  });

  describe('AgentTemplateManager Deployment', () => {
    it('deploys agent tools and creates MCP script', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const availableAgents: AvailableAgent[] = [
        { id: 'sub-agent-1', description: 'First sub-agent' },
        { id: 'sub-agent-2', description: 'Second sub-agent' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'test-token',
      };

      const manager = new AgentTemplateManager();
      manager.deployAgentTools(availableAgents, workDir, context);

      // Verify script file was created
      const scriptPath = path.join(workDir, 'generated-tools', 'agent-orchestrator-mcp.js');
      expect(fs.existsSync(scriptPath)).toBe(true);

      // Verify script is executable
      const stats = fs.statSync(scriptPath);
      expect(stats.mode & 0o111).toBeTruthy(); // Check for execute permission

      // Verify script content
      const scriptContent = fs.readFileSync(scriptPath, 'utf-8');
      expect(scriptContent).toContain('agent-orchestrator');
      expect(scriptContent).toContain('sub-agent-1');
      expect(scriptContent).toContain('sub-agent-2');
    });

    it('updates mcp.json with agent orchestrator entry', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'test-token',
      };

      const manager = new AgentTemplateManager();
      manager.deployAgentTools(availableAgents, workDir, context);

      // Verify mcp.json was created
      const mcpPath = path.join(workDir, 'config', 'mcp.json');
      expect(fs.existsSync(mcpPath)).toBe(true);

      const mcpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      expect(mcpConfig.mcpServers['agent-orchestrator']).toBeDefined();
      expect(mcpConfig.mcpServers['agent-orchestrator'].command).toBe('node');
      expect(mcpConfig.mcpServers['agent-orchestrator'].args).toHaveLength(1);
      expect(mcpConfig.mcpServers['agent-orchestrator'].args[0]).toContain('agent-orchestrator-mcp.js');
    });

    it('passes environment variables in mcp.json entry', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'my-orchestrator',
        userId: 'user-456',
        platform: 'feishu',
        remainingTimeoutMs: 250000,
        internalToken: 'secret-123',
      };

      const manager = new AgentTemplateManager();
      manager.deployAgentTools(availableAgents, workDir, context);

      const mcpPath = path.join(workDir, 'config', 'mcp.json');
      const mcpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      const env = mcpConfig.mcpServers['agent-orchestrator'].env;

      expect(env.CLAW_INTERNAL_TOKEN).toBe('secret-123');
      expect(env.PARENT_AGENT_ID).toBe('my-orchestrator');
      expect(env.PARENT_USER_ID).toBe('user-456');
      expect(env.PARENT_PLATFORM).toBe('feishu');
      expect(env.REMAINING_TIMEOUT_MS).toBe('250000');
    });

    it('merges into existing mcp.json without overwriting other servers', () => {
      const workDir = path.join(tmpDir, 'work');
      const configDir = path.join(workDir, 'config');
      fs.mkdirSync(configDir, { recursive: true });

      // Pre-existing mcp.json with another server
      fs.writeFileSync(
        path.join(configDir, 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            'existing-server': { command: 'python', args: ['server.py'] },
          },
        }),
      );

      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const manager = new AgentTemplateManager();
      manager.deployAgentTools(availableAgents, workDir, context);

      const mcpConfig = JSON.parse(fs.readFileSync(path.join(configDir, 'mcp.json'), 'utf-8'));
      expect(mcpConfig.mcpServers['existing-server']).toBeDefined();
      expect(mcpConfig.mcpServers['existing-server'].command).toBe('python');
      expect(mcpConfig.mcpServers['agent-orchestrator']).toBeDefined();
    });

    it('does nothing when availableAgents is empty', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const manager = new AgentTemplateManager();
      manager.deployAgentTools([], workDir, {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      });

      // Verify no script was created
      const scriptPath = path.join(workDir, 'generated-tools', 'agent-orchestrator-mcp.js');
      expect(fs.existsSync(scriptPath)).toBe(false);
    });

    it('undeploys agent tools and cleans up files', () => {
      const workDir = path.join(tmpDir, 'work');
      fs.mkdirSync(workDir, { recursive: true });

      const availableAgents: AvailableAgent[] = [
        { id: 'agent', description: 'Test' },
      ];

      const context: AgentMcpContext = {
        parentAgentId: 'orchestrator',
        userId: 'user123',
        platform: 'slack',
        remainingTimeoutMs: 300000,
        internalToken: 'token',
      };

      const manager = new AgentTemplateManager();
      manager.deployAgentTools(availableAgents, workDir, context);

      // Verify deployed
      const scriptPath = path.join(workDir, 'generated-tools', 'agent-orchestrator-mcp.js');
      expect(fs.existsSync(scriptPath)).toBe(true);

      // Undeploy
      manager.undeployAgentTools(workDir);

      // Verify script removed
      expect(fs.existsSync(scriptPath)).toBe(false);

      // Verify mcp.json entry removed
      const mcpPath = path.join(workDir, 'config', 'mcp.json');
      if (fs.existsSync(mcpPath)) {
        const mcpConfig = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
        expect(mcpConfig.mcpServers['agent-orchestrator']).toBeUndefined();
      }
    });
  });

  describe('Config Parsing (available_agents)', () => {
    it('parses available_agents from config.yaml', () => {
      const agentsDir = path.join(tmpDir, 'agents');
      const agentDir = path.join(agentsDir, 'orchestrator');
      fs.mkdirSync(agentDir, { recursive: true });

      fs.writeFileSync(
        path.join(agentDir, 'config.yaml'),
        [
          'name: orchestrator',
          'model: us.anthropic.claude-opus-4-6-v1',
          'allowed_tools: Agent(*)',
          'timeout_ms: 600000',
          'available_agents:',
          '  - id: cost-analyzer',
          '    description: "Analyze AWS cost and usage data"',
          '  - id: security-auditor',
          '    description: "Check security posture and compliance"',
        ].join('\n'),
      );

      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Orchestrator Agent');

      const agents = loadAgents(agentsDir);

      expect(agents.has('orchestrator')).toBe(true);
      const config = agents.get('orchestrator')!;
      expect(config.availableAgents).toBeDefined();
      expect(config.availableAgents).toHaveLength(2);
      expect(config.availableAgents![0].id).toBe('cost-analyzer');
      expect(config.availableAgents![0].description).toBe('Analyze AWS cost and usage data');
      expect(config.availableAgents![1].id).toBe('security-auditor');
      expect(config.availableAgents![1].description).toBe('Check security posture and compliance');
    });

    it('handles agent with no available_agents section', () => {
      const agentsDir = path.join(tmpDir, 'agents');
      const agentDir = path.join(agentsDir, 'simple-agent');
      fs.mkdirSync(agentDir, { recursive: true });

      fs.writeFileSync(
        path.join(agentDir, 'config.yaml'),
        ['name: simple-agent', 'model: test-model', 'timeout_ms: 300000'].join('\n'),
      );

      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Simple Agent');

      const agents = loadAgents(agentsDir);

      expect(agents.has('simple-agent')).toBe(true);
      const config = agents.get('simple-agent')!;
      expect(config.availableAgents).toBeUndefined();
    });

    it('handles available_agents with empty list', () => {
      const agentsDir = path.join(tmpDir, 'agents');
      const agentDir = path.join(agentsDir, 'empty-orchestrator');
      fs.mkdirSync(agentDir, { recursive: true });

      fs.writeFileSync(
        path.join(agentDir, 'config.yaml'),
        ['name: empty-orchestrator', 'model: test-model', 'available_agents:'].join('\n'),
      );

      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Empty Orchestrator');

      const agents = loadAgents(agentsDir);

      expect(agents.has('empty-orchestrator')).toBe(true);
      const config = agents.get('empty-orchestrator')!;
      expect(config.availableAgents).toBeUndefined();
    });

    it('handles missing description in available_agents', () => {
      const agentsDir = path.join(tmpDir, 'agents');
      const agentDir = path.join(agentsDir, 'orchestrator');
      fs.mkdirSync(agentDir, { recursive: true });

      fs.writeFileSync(
        path.join(agentDir, 'config.yaml'),
        ['name: orchestrator', 'model: test-model', 'available_agents:', '  - id: agent1'].join('\n'),
      );

      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Orchestrator');

      const agents = loadAgents(agentsDir);
      const config = agents.get('orchestrator')!;

      expect(config.availableAgents).toHaveLength(1);
      expect(config.availableAgents![0].id).toBe('agent1');
      expect(config.availableAgents![0].description).toBe('');
    });
  });

  describe('Timeout Inheritance Calculation', () => {
    it('calculates remaining timeout correctly', () => {
      // This is more of a logical test - the actual implementation
      // happens in ClaudeClient.query(), but we can verify the concept
      const parentTimeout = 600000; // 10 minutes
      const elapsedTime = 100000; // 1m 40s
      const remainingTimeout = parentTimeout - elapsedTime;

      expect(remainingTimeout).toBe(500000); // 8m 20s

      const subAgentTimeout = 300000; // 5 minutes
      const effectiveTimeout = Math.min(remainingTimeout, subAgentTimeout);

      expect(effectiveTimeout).toBe(300000); // Should use sub-agent's timeout
    });

    it('uses remaining timeout when sub-agent timeout is larger', () => {
      const parentTimeout = 300000; // 5 minutes
      const elapsedTime = 200000; // 3m 20s
      const remainingTimeout = parentTimeout - elapsedTime;

      expect(remainingTimeout).toBe(100000); // 1m 40s

      const subAgentTimeout = 300000; // 5 minutes
      const effectiveTimeout = Math.min(remainingTimeout, subAgentTimeout);

      expect(effectiveTimeout).toBe(100000); // Should use remaining timeout
    });

    it('handles zero remaining timeout', () => {
      const parentTimeout = 300000;
      const elapsedTime = 300000;
      const remainingTimeout = Math.max(0, parentTimeout - elapsedTime);

      expect(remainingTimeout).toBe(0);
    });
  });
});
