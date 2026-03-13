import { MessageHandler } from '../src/message-handler';
import { MessageRouter } from '../src/router';
import type { PlatformAdapter, PlatformMessage } from '@claw/shared';

describe('memory commands (/remember and /forget)', () => {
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

  function makeAdapter(): PlatformAdapter & { sentReplies: string[] } {
    return {
      platform: 'feishu',
      handleWebhook: jest.fn(),
      sendTyping: jest.fn().mockResolvedValue(undefined),
      sendReply: jest.fn().mockImplementation(async function (this: any, _msg: PlatformMessage, text: string) {
        this.sentReplies.push(text);
      }),
      sentReplies: [],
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

  function makeMockMemoryStore() {
    return {
      setUserContext: jest.fn(),
      clearUserMemory: jest.fn(),
      getUserMemory: jest.fn().mockReturnValue({ userId: 'user-1', context: [], stats: { totalQueries: 0, avgResponseTimeMs: 0, mostUsedSkills: [] } }),
      getAgentMemory: jest.fn().mockReturnValue({ version: 1, failures: [], patterns: [] }),
      addFailure: jest.fn(),
      updateUserStats: jest.fn(),
    };
  }

  function makeClaudeClientWithMemory(memoryEnabled: boolean) {
    const mockMemoryStore = makeMockMemoryStore();
    return {
      query: jest.fn().mockResolvedValue({ text: 'reply', sessionId: null, durationMs: 50 }),
      buildAuditEntry: jest.fn().mockReturnValue({
        platform: 'feishu', agentId: 'test-agent', userId: 'user-1',
        userName: 'User 1', query: 'hello', responseLength: 5,
        durationMs: 50, success: true,
      }),
      getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
      getAgentConfig: jest.fn().mockReturnValue(
        memoryEnabled
          ? { name: 'test-agent', memory: { enabled: true, userContextMaxChars: 500, agentNotesMaxChars: 1500 } }
          : { name: 'test-agent' }
      ),
      getMemoryStore: jest.fn().mockReturnValue(mockMemoryStore),
      mockMemoryStore,
    } as any;
  }

  describe('/remember command', () => {
    it('stores user context when memory is enabled', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/remember team platform-engineering' }));

      expect(mockClient.getMemoryStore).toHaveBeenCalledWith('test-agent');
      expect(mockClient.mockMemoryStore.setUserContext).toHaveBeenCalledWith(
        'feishu:user-1',
        'team',
        'platform-engineering',
      );
      expect(adapter.sentReplies[0]).toContain('Remembered');
      expect(adapter.sentReplies[0]).toContain('team');
    });

    it('rejects /remember when memory is not enabled', async () => {
      const mockClient = makeClaudeClientWithMemory(false);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/remember team platform' }));

      expect(adapter.sentReplies[0]).toContain('Memory is not enabled');
    });

    it('does not query Claude for /remember command', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/remember key value' }));

      expect(mockClient.query).not.toHaveBeenCalled();
    });

    it('handles memory store errors gracefully', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      mockClient.mockMemoryStore.setUserContext.mockImplementation(() => {
        throw new Error('Disk full');
      });
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/remember key value' }));

      expect(adapter.sentReplies[0]).toContain('Failed to save memory');
    });
  });

  describe('/forget command', () => {
    it('clears user memory when memory is enabled', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/forget' }));

      expect(mockClient.mockMemoryStore.clearUserMemory).toHaveBeenCalledWith('feishu:user-1');
      expect(adapter.sentReplies[0]).toContain('memory has been cleared');
    });

    it('rejects /forget when memory is not enabled', async () => {
      const mockClient = makeClaudeClientWithMemory(false);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/forget' }));

      expect(adapter.sentReplies[0]).toContain('Memory is not enabled');
    });

    it('handles /forget all variant', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/forget all' }));

      expect(mockClient.mockMemoryStore.clearUserMemory).toHaveBeenCalled();
    });

    it('does not query Claude for /forget command', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/forget' }));

      expect(mockClient.query).not.toHaveBeenCalled();
    });

    it('handles memory store errors gracefully on forget', async () => {
      const mockClient = makeClaudeClientWithMemory(true);
      mockClient.mockMemoryStore.clearUserMemory.mockImplementation(() => {
        throw new Error('Permission denied');
      });
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: '/forget' }));

      expect(adapter.sentReplies[0]).toContain('Failed to clear memory');
    });
  });

  describe('backward compatibility', () => {
    it('normal messages still work when agent has no memory config', async () => {
      const mockClient = makeClaudeClientWithMemory(false);
      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClient, router, makeMockSessionManager());
      const adapter = makeAdapter();

      await handler.handleMessage(adapter, makeMsg({ text: 'hello' }));

      expect(mockClient.query).toHaveBeenCalled();
      expect(adapter.sentReplies.length).toBeGreaterThanOrEqual(1);
    });
  });
});
