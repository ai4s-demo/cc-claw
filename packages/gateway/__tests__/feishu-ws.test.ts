import { FeishuWsAdapter } from '../src/adapters/feishu-ws';
import { FeishuAdapter } from '../src/adapters/feishu';
import { MessageHandler } from '../src/message-handler';
import { PlatformMessage } from '@claw/shared';

// Mock the MessageHandler
const mockMessageHandler = {
  handleMessage: jest.fn(),
} as unknown as MessageHandler;

// Mock the FeishuAdapter
const mockSendAdapter = {
  platform: 'feishu',
  sendReply: jest.fn(),
  sendTyping: jest.fn(),
  sendFeedbackCard: jest.fn(),
} as unknown as FeishuAdapter;

describe('FeishuWsAdapter', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createAdapter() {
    return new FeishuWsAdapter({
      appId: 'test-app',
      appSecret: 'test-secret',
      defaultAgentId: 'ops-assistant',
      messageHandler: mockMessageHandler,
      sendAdapter: mockSendAdapter,
    });
  }

  describe('initialization', () => {
    it('creates adapter with correct configuration', () => {
      const adapter = createAdapter();
      expect(adapter).toBeDefined();
      const logs = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
      expect(logs.some((l: string) => l.includes('Feishu WebSocket adapter initialized'))).toBe(true);
    });
  });

  describe('message event handling', () => {
    it('parses and routes text message events', async () => {
      const adapter = createAdapter();

      // Simulate receiving a WebSocket message event
      const eventData = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: 'hello from websocket' }),
            chat_id: 'chat-456',
            message_id: 'msg-789',
          },
          sender: {
            sender_id: { open_id: 'ou_testuser' },
          },
        },
      };

      // Call the private method indirectly by accessing it
      // In real scenario, this would be called by WebSocket message handler
      await (adapter as any).handleEventCallback(eventData);

      // Verify message was routed to handler
      expect(mockMessageHandler.handleMessage).toHaveBeenCalledWith(
        mockSendAdapter,
        expect.objectContaining({
          text: 'hello from websocket',
          userId: 'ou_testuser',
          conversationId: 'chat-456',
          platform: 'feishu',
          agentId: 'ops-assistant',
        }),
      );
    });

    it('strips @mentions from messages', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_abc hello @_user_def world' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: {
            sender_id: { open_id: 'user-1' },
          },
        },
      };

      await (adapter as any).handleEventCallback(eventData);

      expect(mockMessageHandler.handleMessage).toHaveBeenCalledWith(
        mockSendAdapter,
        expect.objectContaining({
          text: 'hello  world', // Note: double space because @mentions are removed
        }),
      );
    });

    it('ignores non-text message events', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'image',
            content: '{}',
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: {
            sender_id: { open_id: 'user-1' },
          },
        },
      };

      await (adapter as any).handleEventCallback(eventData);

      // Should not call message handler for non-text messages
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });

    it('ignores non-message events', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: {
          event_type: 'im.chat.create_v1',
          event_id: 'evt-123',
        },
        event: {},
      };

      await (adapter as any).handleEventCallback(eventData);

      // Should not call message handler for non-message events
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });

    it('ignores empty messages after stripping mentions', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_abc @_user_def' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: {
            sender_id: { open_id: 'user-1' },
          },
        },
      };

      await (adapter as any).handleEventCallback(eventData);

      // Should not call message handler for empty messages
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });

    it('handles malformed event data gracefully', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: null,
        event: null,
      };

      // Should not throw
      await expect((adapter as any).handleEventCallback(eventData)).resolves.not.toThrow();
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });

    it('logs event processing', async () => {
      const adapter = createAdapter();

      const eventData = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: 'test log message' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: {
            sender_id: { open_id: 'user-1' },
          },
        },
      };

      await (adapter as any).handleEventCallback(eventData);

      const logs = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
      expect(logs.some((l: string) => l.includes('WebSocket event received'))).toBe(true);
      expect(logs.some((l: string) => l.includes('WebSocket message parsed'))).toBe(true);
    });
  });

  describe('WebSocket message handling', () => {
    it('handles EVENT_CALLBACK messages', async () => {
      const adapter = createAdapter();

      const wsMessage = {
        type: 'EVENT_CALLBACK',
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-123',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: 'test message' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: {
            sender_id: { open_id: 'user-1' },
          },
        },
      };

      const mockData = Buffer.from(JSON.stringify(wsMessage));
      await (adapter as any).handleWebSocketMessage(mockData);

      expect(mockMessageHandler.handleMessage).toHaveBeenCalled();
    });

    it('handles SYSTEM messages without error', async () => {
      const adapter = createAdapter();

      const wsMessage = {
        type: 'SYSTEM',
        data: 'heartbeat',
      };

      const mockData = Buffer.from(JSON.stringify(wsMessage));

      // Should not throw (handleWebSocketMessage is synchronous)
      expect(() => (adapter as any).handleWebSocketMessage(mockData)).not.toThrow();
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });

    it('handles malformed WebSocket messages gracefully', async () => {
      const adapter = createAdapter();

      const mockData = Buffer.from('invalid json {{{');

      // Should not throw, just log error (handleWebSocketMessage is synchronous)
      expect(() => (adapter as any).handleWebSocketMessage(mockData)).not.toThrow();
      expect(mockMessageHandler.handleMessage).not.toHaveBeenCalled();
    });
  });

  describe('disconnection', () => {
    it('cleans up resources on disconnect', async () => {
      const adapter = createAdapter();

      // Should not throw even if not connected
      await expect(adapter.disconnect()).resolves.not.toThrow();

      const logs = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
      expect(logs.some((l: string) => l.includes('Disconnecting Feishu WebSocket'))).toBe(true);
    });
  });
});
