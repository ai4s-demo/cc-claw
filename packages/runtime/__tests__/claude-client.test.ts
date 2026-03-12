import { ClaudeClient } from '../src/claude-client';
import { SessionManager } from '../src/session-manager';
import type { AgentConfig } from '@claw/shared';

// Mock child_process.spawn
jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));

// Mock fs operations used in query() for workDir/claudeMd/mcp
jest.mock('../src/claudemd-builder', () => ({
  buildClaudeMd: jest.fn(),
}));
jest.mock('../src/mcp-loader', () => ({
  loadMcpConfig: jest.fn(),
}));

describe('ClaudeClient', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeAgent(overrides?: Partial<AgentConfig>): AgentConfig {
    return {
      name: 'test-agent',
      model: 'us.anthropic.claude-sonnet-4-6-v1',
      allowedTools: 'Read,Grep',
      timeoutMs: 30000,
      workDir: '/tmp/test-agent/.work',
      maxTurns: 10,
      ...overrides,
    };
  }

  describe('buildArgs', () => {
    it('builds correct args for a new conversation', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      // Access private method via any
      const args = (client as any).buildArgs(makeAgent(), 'hello', null);
      expect(args).toContain('-p');
      expect(args).toContain('hello');
      expect(args).toContain('--allowedTools');
      expect(args).toContain('Read,Grep');
      expect(args).toContain('--output-format');
      expect(args).toContain('json');
      expect(args).toContain('--max-turns');
      expect(args).toContain('10');
      expect(args).toContain('--model');
      expect(args).toContain('us.anthropic.claude-sonnet-4-6-v1');
      expect(args).not.toContain('--resume');
    });

    it('includes --resume when resuming a session', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const args = (client as any).buildArgs(makeAgent(), 'hello', 'sess-abc');
      expect(args).toContain('--resume');
      expect(args).toContain('sess-abc');
    });

    it('includes --dangerously-skip-permissions when configured', () => {
      const agent = makeAgent({ dangerouslySkipPermissions: true });
      const agents = new Map([['test-agent', agent]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const args = (client as any).buildArgs(agent, 'hello', null);
      expect(args).toContain('--dangerously-skip-permissions');
    });

    it('omits --dangerously-skip-permissions when not configured', () => {
      const agent = makeAgent({ dangerouslySkipPermissions: false });
      const agents = new Map([['test-agent', agent]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const args = (client as any).buildArgs(agent, 'hello', null);
      expect(args).not.toContain('--dangerously-skip-permissions');
    });
  });

  describe('parseJsonOutput', () => {
    it('parses JSON with result string', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const input = JSON.stringify({ result: 'Hello!', session_id: 'sess-1' });
      const output = (client as any).parseJsonOutput(input);
      expect(output.text).toBe('Hello!');
      expect(output.sessionId).toBe('sess-1');
    });

    it('handles non-string result', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const input = JSON.stringify({ result: { key: 'val' }, session_id: 'sess-2' });
      const output = (client as any).parseJsonOutput(input);
      expect(output.text).toContain('key');
      expect(output.sessionId).toBe('sess-2');
    });

    it('falls back to raw text on invalid JSON', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const output = (client as any).parseJsonOutput('not json');
      expect(output.text).toBe('not json');
      expect(output.sessionId).toBeNull();
    });

    it('handles null session_id', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const input = JSON.stringify({ result: 'Hi' });
      const output = (client as any).parseJsonOutput(input);
      expect(output.sessionId).toBeNull();
    });
  });

  describe('buildAuditEntry', () => {
    it('builds audit entry from query result', () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      const entry = client.buildAuditEntry(
        { userMessage: 'test query', platform: 'feishu', userId: 'u1', userName: 'User1', agentId: 'test-agent' },
        { text: 'response', sessionId: 'sess-1', durationMs: 500 },
        true,
      );

      expect(entry.platform).toBe('feishu');
      expect(entry.agentId).toBe('test-agent');
      expect(entry.success).toBe(true);
      expect(entry.durationMs).toBe(500);
      expect(entry.responseLength).toBe(8);
      expect(entry.sessionId).toBe('sess-1');
    });
  });

  describe('query error handling', () => {
    it('throws for unknown agent', async () => {
      const agents = new Map([['test-agent', makeAgent()]]);
      const sessions = new SessionManager();
      const client = new ClaudeClient(agents, sessions);

      await expect(
        client.query({
          userMessage: 'hello',
          platform: 'feishu',
          userId: 'u1',
          userName: 'User1',
          agentId: 'nonexistent',
        }),
      ).rejects.toThrow('Agent "nonexistent" not found');
    });
  });
});
