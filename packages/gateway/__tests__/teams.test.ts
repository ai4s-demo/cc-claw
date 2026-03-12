import * as http from 'http';

// Mock botbuilder before importing TeamsAdapter
const mockProcess = jest.fn();
const mockOnTurnError = jest.fn();
const mockCloudAdapter = jest.fn().mockImplementation(() => ({
  process: mockProcess,
  set onTurnError(handler: any) {
    mockOnTurnError(handler);
  },
}));

jest.mock('botbuilder', () => ({
  CloudAdapter: mockCloudAdapter,
  ConfigurationBotFrameworkAuthentication: jest.fn().mockImplementation(() => ({})),
}), { virtual: true });

import { TeamsAdapter } from '../src/adapters/teams';

function mockRes(): http.ServerResponse {
  const res = {
    writeHead: jest.fn(),
    end: jest.fn(),
  } as unknown as http.ServerResponse;
  return res;
}

function mockReq(): http.IncomingMessage {
  return { url: '/api/messages', method: 'POST', headers: {} } as http.IncomingMessage;
}

function createAdapter() {
  return new TeamsAdapter({
    appId: 'test-app-id',
    appPassword: 'test-app-password',
    defaultAgentId: 'test-agent',
  });
}

describe('TeamsAdapter', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    mockProcess.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('has platform set to "teams"', () => {
    const adapter = createAdapter();
    expect(adapter.platform).toBe('teams');
  });

  it('has requiresRawHttp set to true', () => {
    const adapter = createAdapter();
    expect(adapter.requiresRawHttp).toBe(true);
  });

  describe('activity handling', () => {
    it('handles message activity and returns PlatformMessage', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'message',
              text: 'Hello bot',
              from: { id: 'user-123', name: 'John Doe' },
              conversation: { id: 'conv-456' },
              recipient: { id: 'bot-789' },
              channelId: 'msteams',
              serviceUrl: 'https://smba.trafficmanager.net/',
              id: 'activity-001',
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});

      expect(result).not.toBeNull();
      expect(result!.text).toBe('Hello bot');
      expect(result!.userId).toBe('user-123');
      expect(result!.userName).toBe('John Doe');
      expect(result!.conversationId).toBe('conv-456');
      expect(result!.platform).toBe('teams');
      expect(result!.agentId).toBe('test-agent');
    });

    it('returns null for non-message activity types', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'conversationUpdate',
              from: { id: 'user-123', name: 'John' },
              conversation: { id: 'conv-456' },
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).toBeNull();
    });

    it('returns null for message with empty text', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'message',
              text: '   ',
              from: { id: 'user-123', name: 'John' },
              conversation: { id: 'conv-456' },
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).toBeNull();
    });

    it('returns null when adapter.process throws', async () => {
      const adapter = createAdapter();

      mockProcess.mockRejectedValue(new Error('Bot Framework error'));

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).toBeNull();
    });
  });

  describe('@mention stripping', () => {
    it('strips <at>BotName</at> mentions from text', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'message',
              text: '<at>MyBot</at> what is the weather?',
              from: { id: 'user-123', name: 'John' },
              conversation: { id: 'conv-456' },
              recipient: { id: 'bot-789' },
              channelId: 'msteams',
              serviceUrl: 'https://smba.trafficmanager.net/',
              id: 'act-1',
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).not.toBeNull();
      expect(result!.text).toBe('what is the weather?');
    });

    it('strips multiple <at> mentions', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'message',
              text: '<at>Bot1</at> hello <at>Bot2</at> world',
              from: { id: 'user-123', name: 'John' },
              conversation: { id: 'conv-456' },
              recipient: { id: 'bot-789' },
              channelId: 'msteams',
              serviceUrl: 'https://smba.trafficmanager.net/',
              id: 'act-1',
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).not.toBeNull();
      expect(result!.text).toBe('hello  world');
    });

    it('returns null when text is only @mention', async () => {
      const adapter = createAdapter();

      mockProcess.mockImplementation(
        async (_req: any, _res: any, handler: (context: any) => Promise<void>) => {
          const context = {
            activity: {
              type: 'message',
              text: '<at>MyBot</at>',
              from: { id: 'user-123', name: 'John' },
              conversation: { id: 'conv-456' },
              recipient: { id: 'bot-789' },
              channelId: 'msteams',
              serviceUrl: 'https://smba.trafficmanager.net/',
              id: 'act-1',
            },
            sendActivity: jest.fn(),
          };
          await handler(context);
        },
      );

      const result = await adapter.handleWebhook(mockReq(), mockRes(), {});
      expect(result).toBeNull();
    });
  });

  describe('sendReply', () => {
    it('sends reply via TurnContext.sendActivity', async () => {
      const adapter = createAdapter();
      const mockSendActivity = jest.fn().mockResolvedValue(undefined);

      const msg = {
        text: 'user question',
        userId: 'user-1',
        userName: 'User',
        conversationId: 'conv-1',
        platform: 'teams',
        agentId: 'test-agent',
        replyContext: { context: { sendActivity: mockSendActivity }, conversationRef: {} },
      };

      await adapter.sendReply(msg, 'bot response');
      expect(mockSendActivity).toHaveBeenCalledWith('bot response');
    });

    it('splits long messages into chunks', async () => {
      const adapter = createAdapter();
      const mockSendActivity = jest.fn().mockResolvedValue(undefined);

      const msg = {
        text: 'question',
        userId: 'user-1',
        userName: 'User',
        conversationId: 'conv-1',
        platform: 'teams',
        agentId: 'test-agent',
        replyContext: { context: { sendActivity: mockSendActivity }, conversationRef: {} },
      };

      const longText = 'a'.repeat(8000);
      await adapter.sendReply(msg, longText);
      expect(mockSendActivity.mock.calls.length).toBeGreaterThan(1);
    });
  });

  describe('sendTyping', () => {
    it('sends typing indicator via TurnContext', async () => {
      const adapter = createAdapter();
      const mockSendActivity = jest.fn().mockResolvedValue(undefined);

      const msg = {
        text: 'question',
        userId: 'user-1',
        userName: 'User',
        conversationId: 'conv-1',
        platform: 'teams',
        agentId: 'test-agent',
        replyContext: { context: { sendActivity: mockSendActivity }, conversationRef: {} },
      };

      await adapter.sendTyping(msg);
      expect(mockSendActivity).toHaveBeenCalledWith({ type: 'typing' });
    });
  });
});
