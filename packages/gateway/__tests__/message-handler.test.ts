import { MessageHandler } from '../src/message-handler';
import { MessageRouter } from '../src/router';
import type { PlatformAdapter, PlatformMessage } from '@claw/shared';

describe('MessageHandler', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeMsg(overrides?: Partial<PlatformMessage>): PlatformMessage {
    return {
      text: 'hello',
      userId: 'user-1',
      userName: 'User 1',
      conversationId: 'conv-1',
      platform: 'feishu',
      agentId: 'test-agent',
      replyContext: { chatId: 'chat-1', messageId: 'msg-1' },
      ...overrides,
    };
  }

  function makeAdapter(): PlatformAdapter & {
    sentReplies: string[];
    typingSent: boolean;
  } {
    return {
      platform: 'feishu',
      handleWebhook: jest.fn(),
      sendTyping: jest.fn().mockResolvedValue(undefined),
      sendReply: jest.fn().mockImplementation(async function (this: any, _msg: PlatformMessage, text: string) {
        this.sentReplies.push(text);
      }),
      sentReplies: [],
      typingSent: false,
    };
  }

  function makeMockSessionManager() {
    return {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      touch: jest.fn().mockResolvedValue(undefined),
      expire: jest.fn().mockResolvedValue(undefined),
      cleanup: jest.fn().mockReturnValue(0),
    } as any;
  }

  it('routes message, queries claude, and sends reply', async () => {
    const mockClaudeClient = {
      query: jest.fn().mockResolvedValue({ text: 'Hello from Claude!', sessionId: 'sess-1', durationMs: 100 }),
      buildAuditEntry: jest.fn().mockReturnValue({
        platform: 'feishu', agentId: 'test-agent', userId: 'user-1',
        userName: 'User 1', query: 'hello', responseLength: 18,
        durationMs: 100, success: true,
      }),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(undefined),
      getMemoryStore: jest.fn(),
    } as any;

    const router = new MessageRouter('test-agent', ['test-agent']);
    const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());
    const adapter = makeAdapter();
    const msg = makeMsg();

    await handler.handleMessage(adapter, msg);

    expect(mockClaudeClient.query).toHaveBeenCalledWith(expect.objectContaining({
      userMessage: 'hello',
      platform: 'feishu',
      userId: 'user-1',
      agentId: 'test-agent',
    }));

    // Should have sent processing indicator + actual reply
    expect(adapter.sentReplies.length).toBe(2);
    expect(adapter.sentReplies[0]).toContain('Processing');
    expect(adapter.sentReplies[1]).toBe('Hello from Claude!');
  });

  it('sends error message on query failure', async () => {
    const mockClaudeClient = {
      query: jest.fn().mockRejectedValue(new Error('Claude Code timed out after 300s')),
      buildAuditEntry: jest.fn(),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(undefined),
      getMemoryStore: jest.fn(),
    } as any;

    const router = new MessageRouter('test-agent', ['test-agent']);
    const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());
    const adapter = makeAdapter();

    await handler.handleMessage(adapter, makeMsg());

    const errorReply = adapter.sentReplies.find((r: string) => r.includes('timed out'));
    expect(errorReply).toBeDefined();
  });

  it('sends generic error for non-timeout failures', async () => {
    const mockClaudeClient = {
      query: jest.fn().mockRejectedValue(new Error('spawn error')),
      buildAuditEntry: jest.fn(),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(undefined),
      getMemoryStore: jest.fn(),
    } as any;

    const router = new MessageRouter('test-agent', ['test-agent']);
    const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());
    const adapter = makeAdapter();

    await handler.handleMessage(adapter, makeMsg());

    const errorReply = adapter.sentReplies.find((r: string) => r.includes('Error processing'));
    expect(errorReply).toBeDefined();
  });

  it('logs message received and reply sent', async () => {
    const mockClaudeClient = {
      query: jest.fn().mockResolvedValue({ text: 'reply', sessionId: null, durationMs: 50 }),
      buildAuditEntry: jest.fn().mockReturnValue({
        platform: 'feishu', agentId: 'test-agent', userId: 'user-1',
        userName: 'User 1', query: 'hello', responseLength: 5,
        durationMs: 50, success: true,
      }),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(undefined),
      getMemoryStore: jest.fn(),
    } as any;

    const router = new MessageRouter('test-agent', ['test-agent']);
    const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());
    const adapter = makeAdapter();

    await handler.handleMessage(adapter, makeMsg());

    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('Message received'))).toBe(true);
    expect(calls.some((c: string) => c.includes('Reply sent'))).toBe(true);
  });

  it('emits audit log on success', async () => {
    const mockClaudeClient = {
      query: jest.fn().mockResolvedValue({ text: 'reply', sessionId: null, durationMs: 50 }),
      buildAuditEntry: jest.fn().mockReturnValue({
        platform: 'feishu', agentId: 'test-agent', userId: 'user-1',
        userName: 'User 1', query: 'hello', responseLength: 5,
        durationMs: 50, success: true,
      }),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(undefined),
      getMemoryStore: jest.fn(),
    } as any;

    const router = new MessageRouter('test-agent', ['test-agent']);
    const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());
    const adapter = makeAdapter();

    await handler.handleMessage(adapter, makeMsg());

    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('AUDIT'))).toBe(true);
  });
});
