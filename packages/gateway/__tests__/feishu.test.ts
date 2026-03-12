import * as http from 'http';
import { FeishuAdapter } from '../src/adapters/feishu';

function mockRes(): http.ServerResponse {
  const res = {
    writeHead: jest.fn(),
    end: jest.fn(),
  } as unknown as http.ServerResponse;
  return res;
}

function mockReq(): http.IncomingMessage {
  return {} as http.IncomingMessage;
}

describe('FeishuAdapter', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createAdapter(opts?: Partial<{ verificationToken: string }>) {
    return new FeishuAdapter({
      appId: 'test-app',
      appSecret: 'test-secret',
      defaultAgentId: 'ops-assistant',
      verificationToken: opts?.verificationToken,
    });
  }

  describe('URL verification', () => {
    it('responds to url_verification challenge', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = { type: 'url_verification', challenge: 'test-challenge-123' };
      const result = await adapter.handleWebhook(mockReq(), res, body);

      expect(result).toBeNull();
      expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
      expect(res.end).toHaveBeenCalledWith(JSON.stringify({ challenge: 'test-challenge-123' }));
    });
  });

  describe('token verification', () => {
    it('rejects webhook with wrong token when verificationToken is configured', async () => {
      const adapter = createAdapter({ verificationToken: 'correct-token' });
      const res = mockRes();
      const body = {
        header: { event_type: 'im.message.receive_v1', token: 'wrong-token' },
        event: {},
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).toBeNull();
      expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
    });

    it('accepts webhook with correct token', async () => {
      const adapter = createAdapter({ verificationToken: 'correct-token' });
      const res = mockRes();
      const body = {
        header: {
          event_type: 'im.message.receive_v1',
          event_id: 'evt-1',
          token: 'correct-token',
        },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: 'hello' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: { sender_id: { open_id: 'user-1' } },
        },
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).not.toBeNull();
      expect(result!.text).toBe('hello');
    });
  });

  describe('message parsing', () => {
    it('parses a text message event', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = {
        header: { event_type: 'im.message.receive_v1', event_id: 'evt-1' },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: 'hello world' }),
            chat_id: 'chat-123',
            message_id: 'msg-456',
          },
          sender: {
            sender_id: { open_id: 'ou_abc123' },
          },
        },
      };

      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).not.toBeNull();
      expect(result!.text).toBe('hello world');
      expect(result!.userId).toBe('ou_abc123');
      expect(result!.conversationId).toBe('chat-123');
      expect(result!.platform).toBe('feishu');
      expect(result!.agentId).toBe('ops-assistant');
      expect(result!.replyContext).toEqual({ chatId: 'chat-123', messageId: 'msg-456' });
    });

    it('ignores non-message events', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = {
        header: { event_type: 'im.chat.create_v1' },
        event: {},
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).toBeNull();
    });

    it('ignores non-text messages', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = {
        header: { event_type: 'im.message.receive_v1' },
        event: {
          message: { message_type: 'image' },
        },
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).toBeNull();
    });

    it('handles body with no header/event', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const result = await adapter.handleWebhook(mockReq(), res, { some: 'data' });
      expect(result).toBeNull();
    });
  });

  describe('@mention stripping', () => {
    it('strips @_user_xxx mentions from text', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = {
        header: { event_type: 'im.message.receive_v1', event_id: 'evt-1' },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_abc123 hello there @_user_def456' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: { sender_id: { open_id: 'user-1' } },
        },
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result!.text).toBe('hello there');
    });

    it('returns null when text is only mentions', async () => {
      const adapter = createAdapter();
      const res = mockRes();
      const body = {
        header: { event_type: 'im.message.receive_v1', event_id: 'evt-1' },
        event: {
          message: {
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_abc123' }),
            chat_id: 'chat-1',
            message_id: 'msg-1',
          },
          sender: { sender_id: { open_id: 'user-1' } },
        },
      };
      const result = await adapter.handleWebhook(mockReq(), res, body);
      expect(result).toBeNull();
    });
  });

  it('logs message parsing events', async () => {
    const adapter = createAdapter();
    const res = mockRes();
    const body = {
      header: { event_type: 'im.message.receive_v1', event_id: 'evt-1' },
      event: {
        message: {
          message_type: 'text',
          content: JSON.stringify({ text: 'test log' }),
          chat_id: 'chat-1',
          message_id: 'msg-1',
        },
        sender: { sender_id: { open_id: 'user-1' } },
      },
    };
    await adapter.handleWebhook(mockReq(), res, body);
    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('Message parsed'))).toBe(true);
  });
});
