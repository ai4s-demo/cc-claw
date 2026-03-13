import { MessageHandler } from '../src/message-handler';
import { MessageRouter } from '../src/router';
import type { PlatformAdapter, PlatformMessage, FeedbackAction } from '@claw/shared';
import { MemoryStore } from '@claw/runtime';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

describe('Feedback Collection', () => {
  let tmpDir: string;
  let memoryStore: MemoryStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-feedback-'));
    memoryStore = new MemoryStore(tmpDir);
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    jest.restoreAllMocks();
  });

  function makeMsg(overrides?: Partial<PlatformMessage>): PlatformMessage {
    return {
      text: 'test query',
      userId: 'user-1',
      userName: 'User 1',
      conversationId: 'conv-1',
      platform: 'feishu',
      agentId: 'test-agent',
      replyContext: { chatId: 'chat-1', messageId: 'msg-1' },
      ...overrides,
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

  // ─── Feedback Card Sending ──────────────────────────────────────

  describe('sendFeedbackCard', () => {
    it('sends feedback card after successful reply', async () => {
      const sendFeedbackCard = jest.fn().mockResolvedValue('feedback-query-id-123');

      const adapter: PlatformAdapter = {
        platform: 'feishu',
        handleWebhook: jest.fn(),
        sendTyping: jest.fn().mockResolvedValue(undefined),
        sendReply: jest.fn().mockResolvedValue(undefined),
        sendFeedbackCard,
      };

      const mockClaudeClient = {
        query: jest.fn().mockResolvedValue({
          text: 'Agent response text',
          sessionId: 'sess-1',
          durationMs: 100,
        }),
        buildAuditEntry: jest.fn().mockReturnValue({
          platform: 'feishu',
          agentId: 'test-agent',
          userId: 'user-1',
          userName: 'User 1',
          query: 'test query',
          responseLength: 19,
          durationMs: 100,
          success: true,
        }),
        getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
        getAgentConfig: jest.fn().mockReturnValue(undefined),
        getMemoryStore: jest.fn().mockReturnValue(memoryStore),
      } as any;

      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());

      await handler.handleMessage(adapter, makeMsg());

      expect(sendFeedbackCard).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1' }),
        'Agent response text'
      );
      expect(sendFeedbackCard).toHaveBeenCalledTimes(1);
    });

    it('does not send feedback card if adapter does not support it', async () => {
      const adapter: PlatformAdapter = {
        platform: 'feishu',
        handleWebhook: jest.fn(),
        sendTyping: jest.fn().mockResolvedValue(undefined),
        sendReply: jest.fn().mockResolvedValue(undefined),
        // No sendFeedbackCard method
      };

      const mockClaudeClient = {
        query: jest.fn().mockResolvedValue({
          text: 'Agent response',
          sessionId: 'sess-1',
          durationMs: 100,
        }),
        buildAuditEntry: jest.fn().mockReturnValue({
          platform: 'feishu',
          agentId: 'test-agent',
          userId: 'user-1',
          userName: 'User 1',
          query: 'test query',
          responseLength: 14,
          durationMs: 100,
          success: true,
        }),
        getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
        getAgentConfig: jest.fn().mockReturnValue(undefined),
        getMemoryStore: jest.fn().mockReturnValue(memoryStore),
      } as any;

      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());

      await handler.handleMessage(adapter, makeMsg());

      // Should complete without error
      expect(adapter.sendReply).toHaveBeenCalled();
    });

    it('does not break message flow if sendFeedbackCard fails', async () => {
      const sendFeedbackCard = jest.fn().mockRejectedValue(new Error('Feishu API error'));

      const adapter: PlatformAdapter = {
        platform: 'feishu',
        handleWebhook: jest.fn(),
        sendTyping: jest.fn().mockResolvedValue(undefined),
        sendReply: jest.fn().mockResolvedValue(undefined),
        sendFeedbackCard,
      };

      const mockClaudeClient = {
        query: jest.fn().mockResolvedValue({
          text: 'Agent response',
          sessionId: 'sess-1',
          durationMs: 100,
        }),
        buildAuditEntry: jest.fn().mockReturnValue({
          platform: 'feishu',
          agentId: 'test-agent',
          userId: 'user-1',
          userName: 'User 1',
          query: 'test query',
          responseLength: 14,
          durationMs: 100,
          success: true,
        }),
        getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
        getAgentConfig: jest.fn().mockReturnValue(undefined),
        getMemoryStore: jest.fn().mockReturnValue(memoryStore),
      } as any;

      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());

      await handler.handleMessage(adapter, makeMsg());

      // Should complete successfully despite feedback card failure
      expect(adapter.sendReply).toHaveBeenCalled();
      expect(sendFeedbackCard).toHaveBeenCalled();
    });

    it('sends feedback card after streaming reply', async () => {
      const sendFeedbackCard = jest.fn().mockResolvedValue('feedback-query-id-456');
      const updateReply = jest.fn().mockResolvedValue('msg-id-1');

      const adapter: PlatformAdapter = {
        platform: 'feishu',
        handleWebhook: jest.fn(),
        sendTyping: jest.fn().mockResolvedValue(undefined),
        sendReply: jest.fn().mockResolvedValue(undefined),
        updateReply,
        sendFeedbackCard,
      };

      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { type: 'thinking' as const, turn: 0 };
          yield { type: 'text' as const, content: 'Streamed response' };
          yield { type: 'done' as const, content: 'Streamed response', sessionId: 'sess-1' };
        },
      };

      const mockClaudeClient = {
        queryStream: jest.fn().mockReturnValue(mockStream),
        buildAuditEntry: jest.fn().mockReturnValue({
          platform: 'feishu',
          agentId: 'test-agent',
          userId: 'user-1',
          userName: 'User 1',
          query: 'test query',
          responseLength: 17,
          durationMs: 100,
          success: true,
        }),
        getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
        getAgentConfig: jest.fn().mockReturnValue(undefined),
        getMemoryStore: jest.fn().mockReturnValue(memoryStore),
      } as any;

      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(
        mockClaudeClient,
        router,
        makeMockSessionManager(),
        undefined,
        true // enable streaming
      );

      await handler.handleMessage(adapter, makeMsg());

      expect(sendFeedbackCard).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1' }),
        'Streamed response'
      );
    });
  });

  // ─── Feedback Callback Handling ─────────────────────────────────

  describe('feedback callback handling', () => {
    it('records positive feedback to memory', () => {
      memoryStore.addFeedback('How do I deploy?', 'Use kubectl apply...', 'positive');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback).toBeDefined();
      expect(memory.feedback?.length).toBe(1);
      expect(memory.feedback?.[0].sentiment).toBe('positive');
      expect(memory.feedback?.[0].query).toBe('How do I deploy?');
      expect(memory.feedback?.[0].response).toBe('Use kubectl apply...');
    });

    it('records negative feedback to memory', () => {
      memoryStore.addFeedback('How do I scale?', 'Check the docs...', 'negative');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback).toBeDefined();
      expect(memory.feedback?.length).toBe(1);
      expect(memory.feedback?.[0].sentiment).toBe('negative');
    });

    it('negative feedback also triggers addFailure', () => {
      memoryStore.addFeedback('How do I deploy?', 'Use kubectl...', 'negative');

      const memory = memoryStore.getAgentMemory();
      expect(memory.failures.length).toBeGreaterThan(0);
      expect(memory.failures[0].pattern).toBe('User feedback: negative');
      expect(memory.failures[0].lesson).toContain('User provided negative feedback');
    });

    it('positive feedback does not trigger addFailure', () => {
      memoryStore.addFeedback('How do I deploy?', 'Use kubectl...', 'positive');

      const memory = memoryStore.getAgentMemory();
      expect(memory.failures.length).toBe(0);
    });

    it('truncates long query to 200 chars', () => {
      const longQuery = 'a'.repeat(300);
      memoryStore.addFeedback(longQuery, 'response', 'positive');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback?.[0].query.length).toBe(200);
    });

    it('truncates long response to 200 chars', () => {
      const longResponse = 'b'.repeat(300);
      memoryStore.addFeedback('query', longResponse, 'positive');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback?.[0].response.length).toBe(200);
    });
  });

  // ─── Memory Integration ─────────────────────────────────────────

  describe('memory integration', () => {
    it('maintains FIFO limit of 30 feedback entries', () => {
      for (let i = 0; i < 35; i++) {
        memoryStore.addFeedback(`query ${i}`, `response ${i}`, i % 2 === 0 ? 'positive' : 'negative');
      }

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback?.length).toBe(30);

      // Should keep the most recent 30
      expect(memory.feedback?.[29].query).toBe('query 34');
    });

    it('stores feedback with timestamp', () => {
      const beforeTime = new Date().toISOString();
      memoryStore.addFeedback('query', 'response', 'positive');
      const afterTime = new Date().toISOString();

      const memory = memoryStore.getAgentMemory();
      const timestamp = memory.feedback?.[0].timestamp;

      expect(timestamp).toBeDefined();
      expect(timestamp! >= beforeTime).toBe(true);
      expect(timestamp! <= afterTime).toBe(true);
    });

    it('persists feedback to disk', () => {
      memoryStore.addFeedback('query1', 'response1', 'positive');
      memoryStore.addFeedback('query2', 'response2', 'negative');

      // Create new store instance to read from disk
      const newStore = new MemoryStore(tmpDir);
      const memory = newStore.getAgentMemory();

      expect(memory.feedback?.length).toBe(2);
      expect(memory.feedback?.[0].query).toBe('query1');
      expect(memory.feedback?.[1].query).toBe('query2');
    });

    it('initializes feedback array if not present', () => {
      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback).toBeUndefined();

      memoryStore.addFeedback('query', 'response', 'positive');

      const updatedMemory = memoryStore.getAgentMemory();
      expect(updatedMemory.feedback).toBeDefined();
      expect(updatedMemory.feedback?.length).toBe(1);
    });

    it('handles multiple negative feedback entries', () => {
      memoryStore.addFeedback('query1', 'response1', 'negative');
      memoryStore.addFeedback('query2', 'response2', 'negative');
      memoryStore.addFeedback('query3', 'response3', 'negative');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback?.length).toBe(3);

      // All negative feedback should have triggered failures
      expect(memory.failures.length).toBeGreaterThan(0);
      // Negative feedback pattern should be deduplicated (same pattern)
      const negFeedbackFailure = memory.failures.find(f => f.pattern === 'User feedback: negative');
      expect(negFeedbackFailure).toBeDefined();
      expect(negFeedbackFailure?.occurrences).toBe(3);
    });

    it('handles mixed positive and negative feedback', () => {
      memoryStore.addFeedback('query1', 'response1', 'positive');
      memoryStore.addFeedback('query2', 'response2', 'negative');
      memoryStore.addFeedback('query3', 'response3', 'positive');

      const memory = memoryStore.getAgentMemory();
      expect(memory.feedback?.length).toBe(3);

      // Only 1 failure should be recorded (from 1 negative feedback)
      const negFeedbackFailure = memory.failures.find(f => f.pattern === 'User feedback: negative');
      expect(negFeedbackFailure?.occurrences).toBe(1);
    });
  });

  // ─── Adapter parseFeedbackAction ────────────────────────────────

  describe('parseFeedbackAction', () => {
    it('returns FeedbackAction when action is feedback', () => {
      const mockBody = {
        open_id: 'user-123',
        action: {
          value: {
            action: 'feedback',
            feedback_query_id: 'fq-123',
            agent_id: 'test-agent',
            sentiment: 'positive',
            user_query: 'How do I deploy?',
            agent_response: 'Use kubectl apply...',
          },
        },
      };

      // Simulate adapter's parseFeedbackAction
      const parseFeedbackAction = (body: unknown): FeedbackAction | null => {
        const payload = body as Record<string, unknown>;
        const action = payload.action as Record<string, unknown> | undefined;
        if (!action?.value) return null;

        const value = action.value as Record<string, string>;
        if (value.action !== 'feedback') return null;

        return {
          feedbackQueryId: value.feedback_query_id,
          userId: (payload.open_id as string) || '',
          agentId: value.agent_id,
          sentiment: value.sentiment as 'positive' | 'negative',
          agentResponse: value.agent_response,
          userQuery: value.user_query,
        };
      };

      const result = parseFeedbackAction(mockBody);
      expect(result).not.toBeNull();
      expect(result?.feedbackQueryId).toBe('fq-123');
      expect(result?.userId).toBe('user-123');
      expect(result?.agentId).toBe('test-agent');
      expect(result?.sentiment).toBe('positive');
    });

    it('returns null when action is not feedback', () => {
      const mockBody = {
        action: {
          value: {
            action: 'switch_agent',
            agent_id: 'other-agent',
          },
        },
      };

      const parseFeedbackAction = (body: unknown): FeedbackAction | null => {
        const payload = body as Record<string, unknown>;
        const action = payload.action as Record<string, unknown> | undefined;
        if (!action?.value) return null;

        const value = action.value as Record<string, string>;
        if (value.action !== 'feedback') return null;

        return {
          feedbackQueryId: value.feedback_query_id,
          userId: (payload.open_id as string) || '',
          agentId: value.agent_id,
          sentiment: value.sentiment as 'positive' | 'negative',
          agentResponse: value.agent_response,
          userQuery: value.user_query,
        };
      };

      const result = parseFeedbackAction(mockBody);
      expect(result).toBeNull();
    });

    it('returns null when action structure is invalid', () => {
      const mockBody = {
        not_action: 'invalid',
      };

      const parseFeedbackAction = (body: unknown): FeedbackAction | null => {
        const payload = body as Record<string, unknown>;
        const action = payload.action as Record<string, unknown> | undefined;
        if (!action?.value) return null;

        const value = action.value as Record<string, string>;
        if (value.action !== 'feedback') return null;

        return {
          feedbackQueryId: value.feedback_query_id,
          userId: (payload.open_id as string) || '',
          agentId: value.agent_id,
          sentiment: value.sentiment as 'positive' | 'negative',
          agentResponse: value.agent_response,
          userQuery: value.user_query,
        };
      };

      const result = parseFeedbackAction(mockBody);
      expect(result).toBeNull();
    });
  });

  // ─── Non-blocking Behavior ──────────────────────────────────────

  describe('non-blocking behavior', () => {
    it('message flow continues if feedback storage fails', async () => {
      const sendFeedbackCard = jest.fn().mockResolvedValue('feedback-query-id-789');

      // Mock memory store that throws on addFeedback
      const failingMemoryStore = {
        ...memoryStore,
        addFeedback: jest.fn().mockImplementation(() => {
          throw new Error('Disk full');
        }),
      };

      const adapter: PlatformAdapter = {
        platform: 'feishu',
        handleWebhook: jest.fn(),
        sendTyping: jest.fn().mockResolvedValue(undefined),
        sendReply: jest.fn().mockResolvedValue(undefined),
        sendFeedbackCard,
      };

      const mockClaudeClient = {
        query: jest.fn().mockResolvedValue({
          text: 'Agent response',
          sessionId: 'sess-1',
          durationMs: 100,
        }),
        buildAuditEntry: jest.fn().mockReturnValue({
          platform: 'feishu',
          agentId: 'test-agent',
          userId: 'user-1',
          userName: 'User 1',
          query: 'test query',
          responseLength: 14,
          durationMs: 100,
          success: true,
        }),
        getAgentWorkDir: jest.fn().mockReturnValue('/tmp/test-agent'),
        getAgentConfig: jest.fn().mockReturnValue(undefined),
        getMemoryStore: jest.fn().mockReturnValue(failingMemoryStore),
      } as any;

      const router = new MessageRouter('test-agent', ['test-agent']);
      const handler = new MessageHandler(mockClaudeClient, router, makeMockSessionManager());

      // Should complete without throwing
      await expect(handler.handleMessage(adapter, makeMsg())).resolves.not.toThrow();
      expect(adapter.sendReply).toHaveBeenCalled();
    });
  });
});
