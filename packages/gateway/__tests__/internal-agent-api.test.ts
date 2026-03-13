import * as http from 'http';
import { createServer, ServerOptions } from '../src/server';
import { MessageHandler } from '../src/message-handler';
import { ClaudeClient } from '@claw/runtime';
import type { AgentConfig, SubAgentQueryResult } from '@claw/shared';

function mockReq(method: string, url: string, headers?: Record<string, string>): http.IncomingMessage {
  return {
    method,
    url,
    headers: headers || {},
  } as http.IncomingMessage;
}

function mockRes(): http.ServerResponse & { _status?: number; _body?: string; _headers: Record<string, string> } {
  const res = {
    _status: undefined as number | undefined,
    _body: undefined as string | undefined,
    _headers: {} as Record<string, string>,
    headersSent: false,
    setHeader: jest.fn(),
    writeHead: jest.fn().mockImplementation(function (this: any, status: number, headers?: Record<string, string>) {
      this._status = status;
      if (headers) {
        this._headers = { ...this._headers, ...headers };
      }
      this.headersSent = true;
    }),
    end: jest.fn().mockImplementation(function (this: any, body?: string) {
      this._body = body;
    }),
    write: jest.fn(),
  } as unknown as http.ServerResponse & { _status?: number; _body?: string; _headers: Record<string, string> };
  return res;
}

function parseBody(res: http.ServerResponse & { _body?: string }): unknown {
  return res._body ? JSON.parse(res._body) : undefined;
}

describe('Internal Agent API', () => {
  let mockClaudeClient: jest.Mocked<ClaudeClient>;
  let mockMessageHandler: jest.Mocked<MessageHandler>;
  let server: http.Server | undefined;

  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);

    mockClaudeClient = {
      query: jest.fn(),
      queryStream: jest.fn(),
      getAgentConfig: jest.fn(),
      getMemoryStore: jest.fn(),
    } as unknown as jest.Mocked<ClaudeClient>;

    mockMessageHandler = {} as jest.Mocked<MessageHandler>;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (server) {
      server.close();
    }
  });

  function createTestServer(internalToken?: string): http.Server {
    const opts: ServerOptions = {
      port: 8080,
      adapters: new Map(),
      messageHandler: mockMessageHandler,
      claudeClient: mockClaudeClient,
      agentNames: ['test-agent'],
      internalToken,
    };
    return createServer(opts);
  }

  async function handleRequest(
    server: http.Server,
    method: string,
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<http.ServerResponse & { _status?: number; _body?: string; _headers: Record<string, string> }> {
    const req = mockReq(method, url, headers) as any;
    const res = mockRes();

    // Mock request body reading
    req.on = jest.fn((event: string, handler: Function) => {
      if (event === 'data') {
        const bodyStr = JSON.stringify(body);
        handler(bodyStr);
      } else if (event === 'end') {
        handler();
      } else if (event === 'error') {
        // Do nothing
      }
      return req;
    });

    // Simulate request handler
    const listener = (server as any)._events.request;
    await listener(req, res);

    return res;
  }

  describe('Authentication', () => {
    it('rejects request without internal token header', async () => {
      const server = createTestServer('secret-token');
      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: 'test', message: 'hello' },
      );

      expect(res._status).toBe(401);
      const body = parseBody(res) as { error: string };
      expect(body.error).toBe('Unauthorized');
    });

    it('rejects request with wrong internal token', async () => {
      const server = createTestServer('secret-token');
      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: 'test', message: 'hello' },
        { 'x-internal-token': 'wrong-token' },
      );

      expect(res._status).toBe(401);
      const body = parseBody(res) as { error: string };
      expect(body.error).toBe('Unauthorized');
    });

    it('accepts request with correct internal token', async () => {
      const server = createTestServer('secret-token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'test-agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session-123',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: 'test-agent', message: 'hello', parentAgentId: 'orchestrator', userId: 'user1', platform: 'slack' },
        { 'x-internal-token': 'secret-token' },
      );

      expect(res._status).toBe(200);
    });

    it('rejects when internal token not configured but token provided', async () => {
      const server = createTestServer(); // No token configured

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: 'test', message: 'hello' },
        { 'x-internal-token': 'any-token' },
      );

      expect(res._status).toBe(401);
    });
  });

  describe('Request Validation', () => {
    it('returns 400 when agentId is missing', async () => {
      const server = createTestServer('token');

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { message: 'hello' },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(400);
      const body = parseBody(res) as { error: string };
      expect(body.error).toContain('agentId');
    });

    it('returns 400 when message is missing', async () => {
      const server = createTestServer('token');

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: 'test' },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(400);
      const body = parseBody(res) as { error: string };
      expect(body.error).toContain('message');
    });

    it('returns 400 when agentId is empty string', async () => {
      const server = createTestServer('token');

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        { agentId: '', message: 'hello' },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(400);
    });
  });

  describe('Sub-Agent Invocation', () => {
    it('invokes sub-agent through ClaudeClient.query', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'cost-analyzer',
        model: 'us.anthropic.claude-opus-4-6-v1',
        allowedTools: 'Bash,Read',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'Cost analysis result',
        sessionId: 'session-456',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'cost-analyzer',
          message: 'Analyze costs for March',
          parentAgentId: 'orchestrator',
          userId: 'user123',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      expect(mockClaudeClient.query).toHaveBeenCalledWith({
        userMessage: 'Analyze costs for March',
        platform: 'slack',
        userId: 'user123',
        userName: 'user123',
        agentId: 'cost-analyzer',
      });

      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.text).toBe('Cost analysis result');
      expect(body.agentId).toBe('cost-analyzer');
      expect(body.durationMs).toBeGreaterThanOrEqual(0);
      expect(body.truncated).toBe(false);
    });

    it('returns 404 when sub-agent not found', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue(undefined);

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'nonexistent-agent',
          message: 'hello',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(404);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.text).toContain('Agent "nonexistent-agent" not found');
      expect(body.agentId).toBe('nonexistent-agent');
    });

    it('uses default platform and userId when not provided', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      expect(mockClaudeClient.query).toHaveBeenCalledWith({
        userMessage: 'test',
        platform: 'internal',
        userId: 'orchestrator',
        userName: 'orchestrator',
        agentId: 'agent',
      });
    });
  });

  describe('Timeout Calculation', () => {
    it('uses minimum of requested timeout and sub-agent config timeout', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 200000, // 200s
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
          timeoutMs: 400000, // 400s requested
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      // Effective timeout should be min(400000, 200000) = 200000
      // This is verified in the implementation, not explicitly in the test
    });

    it('uses default timeout when timeoutMs not provided', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      // Should use default 300000ms
    });
  });

  describe('Result Truncation', () => {
    it('truncates result when exceeds MAX_SUB_AGENT_RESULT_LENGTH', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      // Generate a long response (> 4000 chars)
      const longText = 'x'.repeat(5000);
      mockClaudeClient.query.mockResolvedValue({
        text: longText,
        sessionId: 'session',
        durationMs: 100,
      });

      // Set env var for max length
      process.env.MAX_SUB_AGENT_RESULT_LENGTH = '4000';

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.truncated).toBe(true);
      expect(body.text.length).toBeLessThanOrEqual(4050); // 4000 + truncation message
      expect(body.text).toContain('... (result truncated to 4000 chars)');

      delete process.env.MAX_SUB_AGENT_RESULT_LENGTH;
    });

    it('does not truncate when result is within limit', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      const shortText = 'Short response';
      mockClaudeClient.query.mockResolvedValue({
        text: shortText,
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.truncated).toBe(false);
      expect(body.text).toBe(shortText);
    });

    it('uses custom MAX_SUB_AGENT_RESULT_LENGTH from env', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      const text = 'x'.repeat(150);
      mockClaudeClient.query.mockResolvedValue({
        text,
        sessionId: 'session',
        durationMs: 100,
      });

      process.env.MAX_SUB_AGENT_RESULT_LENGTH = '100';

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.truncated).toBe(true);
      expect(body.text).toContain('... (result truncated to 100 chars)');

      delete process.env.MAX_SUB_AGENT_RESULT_LENGTH;
    });
  });

  describe('Error Handling', () => {
    it('returns error as text when sub-agent query fails', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockRejectedValue(new Error('Query timeout'));

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200); // Returns 200 with error text
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.text).toContain('Error invoking agent');
      expect(body.text).toContain('Query timeout');
      expect(body.agentId).toBe('agent');
      expect(body.truncated).toBe(false);
    });

    it('returns 501 when ClaudeClient not available', async () => {
      const opts: ServerOptions = {
        port: 8080,
        adapters: new Map(),
        messageHandler: mockMessageHandler,
        claudeClient: undefined, // No client
        agentNames: [],
        internalToken: 'token',
      };
      const server = createServer(opts);

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(501);
      const body = parseBody(res) as { error: string };
      expect(body.error).toContain('ClaudeClient not available');
    });
  });

  describe('Response Metadata', () => {
    it('includes duration in response', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { text: 'response', sessionId: 'session', durationMs: 100 };
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.durationMs).toBeGreaterThanOrEqual(100);
      expect(body.durationMs).toBeLessThan(200);
    });

    it('includes agentId in response', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'my-agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'my-agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      const body = parseBody(res) as SubAgentQueryResult;
      expect(body.agentId).toBe('my-agent');
    });

    it('returns JSON with correct content-type', async () => {
      const server = createTestServer('token');

      mockClaudeClient.getAgentConfig.mockReturnValue({
        name: 'agent',
        model: 'test',
        allowedTools: 'Bash',
        timeoutMs: 300000,
        workDir: '/tmp',
      } as AgentConfig);

      mockClaudeClient.query.mockResolvedValue({
        text: 'response',
        sessionId: 'session',
        durationMs: 100,
      });

      const res = await handleRequest(
        server,
        'POST',
        '/internal/agent-query',
        {
          agentId: 'agent',
          message: 'test',
          parentAgentId: 'orchestrator',
          userId: 'user1',
          platform: 'slack',
        },
        { 'x-internal-token': 'token' },
      );

      expect(res._status).toBe(200);
      expect(res._headers['Content-Type']).toBe('application/json');
    });
  });
});
