import * as https from 'https';
import WebSocket from 'ws';
import { PlatformMessage, Logger } from '@claw/shared';
import { FeishuAdapter } from './feishu';
import { MessageHandler } from '../message-handler';

const log = new Logger('feishu-ws');

const FEISHU_WS_ENDPOINT_URL = 'https://open.feishu.cn/open-apis/callback/ws/endpoint';
const HEARTBEAT_INTERVAL_MS = 30000; // Send ping every 30 seconds

export interface FeishuWsAdapterOptions {
  appId: string;
  appSecret: string;
  defaultAgentId: string;
  messageHandler: MessageHandler;
  sendAdapter: FeishuAdapter;
}

/**
 * Feishu WebSocket adapter for local development.
 * Uses Feishu's long-connection (长连接) mode to receive events via WebSocket,
 * eliminating the need for a public webhook URL.
 *
 * This adapter only handles message RECEIVING. All sending (sendReply, sendFeedbackCard, etc.)
 * is delegated to the FeishuAdapter instance.
 */
export class FeishuWsAdapter {
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly defaultAgentId: string;
  private readonly messageHandler: MessageHandler;
  private readonly sendAdapter: FeishuAdapter;
  private ws?: WebSocket;
  private heartbeatTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 10;
  private readonly baseReconnectDelay = 1000;
  private isShuttingDown = false;

  constructor(options: FeishuWsAdapterOptions) {
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.defaultAgentId = options.defaultAgentId;
    this.messageHandler = options.messageHandler;
    this.sendAdapter = options.sendAdapter;

    log.info('Feishu WebSocket adapter initialized', {
      appId: this.appId,
      defaultAgentId: this.defaultAgentId,
    });
  }

  /**
   * Start the WebSocket connection to Feishu.
   * Sets up event listeners and begins receiving messages.
   */
  async connect(): Promise<void> {
    log.info('Starting Feishu WebSocket connection', { appId: this.appId });

    try {
      // Get WebSocket endpoint URL from Feishu API
      const wsUrl = await this.getWebSocketEndpoint();
      log.info('Got WebSocket endpoint', { url: wsUrl ? '[URL]' : '[missing]' });

      // Connect to WebSocket
      await this.connectWebSocket(wsUrl);
      this.reconnectAttempts = 0; // Reset on successful connection

      log.info('Feishu WebSocket connection established', { appId: this.appId });
    } catch (error) {
      log.error('Failed to start Feishu WebSocket connection', {
        error: String(error),
        appId: this.appId,
      });
      // Try to reconnect
      this.scheduleReconnect();
    }
  }

  /**
   * Gracefully disconnect the WebSocket connection.
   */
  async disconnect(): Promise<void> {
    log.info('Disconnecting Feishu WebSocket', { appId: this.appId });
    this.isShuttingDown = true;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.ws) {
      try {
        this.ws.close();
        log.info('Feishu WebSocket disconnected successfully');
      } catch (error) {
        log.error('Error during WebSocket disconnect', { error: String(error) });
      }
    }
  }

  /**
   * Get WebSocket endpoint URL from Feishu API.
   */
  private async getWebSocketEndpoint(): Promise<string> {
    const token = await this.getTenantAccessToken();

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: '/open-apis/callback/ws/endpoint',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const result = JSON.parse(data);
              if (result.code !== 0) {
                reject(new Error(`Feishu WS endpoint error: ${result.msg}`));
              } else {
                resolve(result.data?.url || '');
              }
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Get tenant access token for API calls.
   */
  private async getTenantAccessToken(): Promise<string> {
    const payload = JSON.stringify({
      app_id: this.appId,
      app_secret: this.appSecret,
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: '/open-apis/auth/v3/tenant_access_token/internal',
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const result = JSON.parse(data);
              if (result.code !== 0) {
                reject(new Error(`Feishu token error: ${result.msg}`));
              } else {
                resolve(result.tenant_access_token);
              }
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  /**
   * Connect to the WebSocket and set up event handlers.
   */
  private async connectWebSocket(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);

      this.ws.on('open', () => {
        log.info('WebSocket connection opened');
        this.startHeartbeat();
        resolve();
      });

      this.ws.on('message', (data: WebSocket.Data) => {
        this.handleWebSocketMessage(data);
      });

      this.ws.on('error', (error) => {
        log.error('WebSocket error', { error: String(error) });
      });

      this.ws.on('close', (code, reason) => {
        log.warn('WebSocket connection closed', { code, reason: reason.toString() });
        this.stopHeartbeat();

        // Auto-reconnect if not shutting down
        if (!this.isShuttingDown) {
          this.scheduleReconnect();
        }
      });

      // Set connection timeout
      setTimeout(() => {
        if (this.ws?.readyState !== WebSocket.OPEN) {
          reject(new Error('WebSocket connection timeout'));
        }
      }, 10000);
    });
  }

  /**
   * Handle incoming WebSocket message.
   */
  private handleWebSocketMessage(data: WebSocket.Data): void {
    try {
      const message = JSON.parse(data.toString());
      log.debug('WebSocket message received', { type: message.type });

      // Handle different message types
      if (message.type === 'SYSTEM') {
        // System messages like heartbeat confirmation
        log.debug('System message', { message });
      } else if (message.type === 'EVENT_CALLBACK') {
        // Event callback - actual Feishu event
        this.handleEventCallback(message);
      } else {
        log.debug('Unknown message type', { type: message.type });
      }
    } catch (error) {
      log.error('Error parsing WebSocket message', {
        error: String(error),
        data: data.toString().substring(0, 200),
      });
    }
  }

  /**
   * Handle Feishu event callback.
   */
  private async handleEventCallback(message: any): Promise<void> {
    try {
      const header = message.header;
      const event = message.event;

      log.info('WebSocket event received', {
        eventType: header?.event_type,
        eventId: header?.event_id,
      });

      // Only handle im.message.receive_v1
      if (header?.event_type !== 'im.message.receive_v1') {
        log.debug('Ignoring non-message event', { eventType: header?.event_type });
        return;
      }

      const msg = event?.message;
      if (!msg || msg.message_type !== 'text') {
        log.debug('Ignoring non-text message', { messageType: msg?.message_type });
        return;
      }

      // Parse text content
      let text = '';
      try {
        const content = JSON.parse(msg.content);
        text = content.text || '';
      } catch {
        text = msg.content || '';
      }

      // Strip @mentions
      text = text.replace(/@_user_\w+/g, '').trim();

      if (!text) {
        log.debug('Empty message after stripping mentions, ignoring');
        return;
      }

      const sender = event?.sender;
      const senderId = sender?.sender_id;
      const chatId = msg.chat_id;
      const messageId = msg.message_id;

      const platformMsg: PlatformMessage = {
        text,
        userId: senderId?.open_id || '',
        userName: senderId?.open_id || '',
        conversationId: chatId || '',
        platform: 'feishu',
        agentId: this.defaultAgentId,
        replyContext: { chatId, messageId },
      };

      log.info('WebSocket message parsed', {
        userId: platformMsg.userId,
        conversationId: platformMsg.conversationId,
        agentId: platformMsg.agentId,
        textLength: text.length,
        textPreview: text.substring(0, 80),
      });

      // Route to message handler with the send adapter for replies
      await this.messageHandler.handleMessage(this.sendAdapter, platformMsg);
    } catch (error) {
      log.error('Error handling event callback', {
        error: String(error),
        stack: (error as Error).stack,
      });
    }
  }

  /**
   * Start sending heartbeat pings to keep connection alive.
   */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        try {
          this.ws.ping();
          log.debug('Heartbeat ping sent');
        } catch (error) {
          log.warn('Failed to send heartbeat', { error: String(error) });
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Stop heartbeat timer.
   */
  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  /**
   * Schedule reconnection with exponential backoff.
   */
  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectAttempts >= this.maxReconnectAttempts) {
      log.error('Max reconnection attempts reached, giving up', {
        attempts: this.reconnectAttempts,
      });
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(
      this.baseReconnectDelay * Math.pow(2, this.reconnectAttempts - 1),
      60000, // Max 60 seconds
    );

    log.info('Scheduling reconnection', {
      attempt: this.reconnectAttempts,
      delayMs: delay,
    });

    this.reconnectTimer = setTimeout(() => {
      log.info('Attempting to reconnect', { attempt: this.reconnectAttempts });
      this.connect();
    }, delay);
  }
}
