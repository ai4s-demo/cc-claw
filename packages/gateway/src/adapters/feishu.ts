import * as http from 'http';
import * as https from 'https';
import * as crypto from 'crypto';
import { PlatformAdapter, PlatformMessage, Logger } from '@claw/shared';

const log = new Logger('feishu');

const FEISHU_MESSAGE_CHAR_LIMIT = 4000;

export interface FeishuAdapterOptions {
  appId: string;
  appSecret: string;
  verificationToken?: string;
  encryptKey?: string;
  defaultAgentId: string;
}

export class FeishuAdapter implements PlatformAdapter {
  readonly platform = 'feishu';
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly verificationToken: string;
  private readonly encryptKey: string;
  private readonly defaultAgentId: string;
  private tenantAccessToken = '';
  private tokenExpiresAt = 0;

  constructor(options: FeishuAdapterOptions) {
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.verificationToken = options.verificationToken || '';
    this.encryptKey = options.encryptKey || '';
    this.defaultAgentId = options.defaultAgentId;
    log.info('Feishu adapter initialized', {
      appId: this.appId,
      defaultAgentId: this.defaultAgentId,
      hasVerificationToken: !!this.verificationToken,
      hasEncryptKey: !!this.encryptKey,
    });
  }

  async handleWebhook(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: unknown,
  ): Promise<PlatformMessage | null> {
    let payload = body as Record<string, unknown>;

    // Decrypt body if encrypt_key is configured and body contains "encrypt" field
    if (this.encryptKey && typeof payload.encrypt === 'string') {
      try {
        const decrypted = this.decryptBody(payload.encrypt);
        payload = JSON.parse(decrypted);
        log.debug('Webhook body decrypted successfully');
      } catch (err) {
        log.error('Failed to decrypt webhook body', { error: String(err) });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Decryption failed' }));
        return null;
      }
    }

    // URL verification challenge
    if (payload.type === 'url_verification') {
      log.info('URL verification challenge received');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ challenge: payload.challenge }));
      return null;
    }

    // Verify token if configured
    const token = (payload.header as Record<string, unknown> | undefined)?.token as string | undefined;
    if (this.verificationToken && token !== this.verificationToken) {
      log.warn('Webhook verification token mismatch', { received: token ? '[present]' : '[missing]' });
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid verification token' }));
      return null;
    }

    const header = payload.header as Record<string, unknown> | undefined;
    const event = payload.event as Record<string, unknown> | undefined;

    if (!header || !event) {
      log.debug('Non-event webhook received, ignoring', { keys: Object.keys(payload) });
      res.writeHead(200);
      res.end();
      return null;
    }

    const eventType = header.event_type as string;
    log.info('Webhook event received', {
      eventType,
      eventId: header.event_id,
    });

    // Only handle im.message.receive_v1
    if (eventType !== 'im.message.receive_v1') {
      log.debug('Ignoring non-message event', { eventType });
      res.writeHead(200);
      res.end();
      return null;
    }

    const message = event.message as Record<string, unknown> | undefined;
    if (!message || message.message_type !== 'text') {
      log.debug('Ignoring non-text message', { messageType: message?.message_type });
      res.writeHead(200);
      res.end();
      return null;
    }

    // Acknowledge immediately
    res.writeHead(200);
    res.end();

    // Parse text content
    let text = '';
    try {
      const content = JSON.parse(message.content as string);
      text = content.text || '';
    } catch {
      text = (message.content as string) || '';
    }

    // Strip @mentions
    text = text.replace(/@_user_\w+/g, '').trim();

    if (!text) {
      log.debug('Empty message after stripping mentions, ignoring');
      return null;
    }

    const sender = event.sender as Record<string, unknown> | undefined;
    const senderId = sender?.sender_id as Record<string, string> | undefined;
    const chatId = message.chat_id as string;
    const messageId = message.message_id as string;

    const platformMsg: PlatformMessage = {
      text,
      userId: senderId?.open_id || '',
      userName: senderId?.open_id || '',
      conversationId: chatId || '',
      platform: this.platform,
      agentId: this.defaultAgentId,
      replyContext: { chatId, messageId },
    };

    log.info('Message parsed', {
      userId: platformMsg.userId,
      conversationId: platformMsg.conversationId,
      agentId: platformMsg.agentId,
      textLength: text.length,
      textPreview: text.substring(0, 80),
    });

    return platformMsg;
  }

  async sendTyping(_msg: PlatformMessage): Promise<void> {
    // Feishu doesn't have a typing indicator API
    log.debug('sendTyping called (no-op for Feishu)');
  }

  async sendReply(msg: PlatformMessage, text: string): Promise<void> {
    const ctx = msg.replyContext as { chatId: string; messageId: string };

    log.info('Sending reply', {
      chatId: ctx.chatId,
      messageId: ctx.messageId,
      textLength: text.length,
    });

    // Split long messages
    const chunks = splitMessage(text, FEISHU_MESSAGE_CHAR_LIMIT);
    if (chunks.length > 1) {
      log.info('Splitting long message', { totalLength: text.length, chunks: chunks.length });
    }

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      await this.sendFeishuReply(ctx.messageId, chunk);
      log.debug('Chunk sent', { chunkIndex: i, chunkLength: chunk.length });
    }

    log.info('Reply sent successfully', { chatId: ctx.chatId, chunks: chunks.length });
  }

  /**
   * Send an interactive card message for agent selection.
   */
  async sendAgentCard(msg: PlatformMessage, agents: string[], currentAgent: string): Promise<void> {
    const ctx = msg.replyContext as { chatId: string; messageId: string };

    const buttons = agents.map(a => ({
      tag: 'button',
      text: { tag: 'plain_text', content: a === currentAgent ? `✅ ${a}` : a },
      type: a === currentAgent ? 'primary' : 'default',
      value: { action: 'switch_agent', agent_id: a },
    }));

    const card = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: '🤖 选择 Agent' },
        template: 'blue',
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `当前 Agent: **${currentAgent}**\n\n输入 \`/new\` 开启新对话 · 输入 \`/help\` 查看帮助`,
          },
        },
        {
          tag: 'action',
          actions: buttons,
        },
      ],
    };

    await this.sendFeishuCard(ctx.messageId, card);
    log.info('Agent card sent', { chatId: ctx.chatId });
  }

  /**
   * Handle card action callback (user clicked an agent button).
   * Returns the selected agentId or null.
   */
  parseCardAction(body: unknown): { userId: string; agentId: string } | null {
    const payload = body as Record<string, unknown>;
    // Feishu card callback has action field
    const action = payload.action as Record<string, unknown> | undefined;
    if (!action?.value) return null;
    const value = action.value as Record<string, string>;
    if (value.action !== 'switch_agent' || !value.agent_id) return null;
    const userId = (payload.open_id as string) || '';
    return { userId, agentId: value.agent_id };
  }

  /**
   * Send an interactive feedback card with thumbs up/down buttons.
   */
  async sendFeedbackCard(msg: PlatformMessage, agentResponse: string): Promise<string> {
    const ctx = msg.replyContext as { chatId: string; messageId: string };
    const feedbackQueryId = crypto.randomUUID();

    const card = {
      config: { wide_screen_mode: true },
      elements: [
        {
          tag: 'div',
          text: { tag: 'plain_text', content: 'Was this response helpful?' },
        },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '👍 Helpful' },
              type: 'primary',
              value: {
                action: 'feedback',
                feedback_query_id: feedbackQueryId,
                agent_id: msg.agentId,
                sentiment: 'positive',
                user_query: msg.text.substring(0, 200),
                agent_response: agentResponse.substring(0, 200),
              },
            },
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '👎 Not Helpful' },
              type: 'default',
              value: {
                action: 'feedback',
                feedback_query_id: feedbackQueryId,
                agent_id: msg.agentId,
                sentiment: 'negative',
                user_query: msg.text.substring(0, 200),
                agent_response: agentResponse.substring(0, 200),
              },
            },
          ],
        },
      ],
    };

    // Send using same logic as sendAgentCard
    await this.sendFeishuCard(ctx.messageId, card);
    return feedbackQueryId;
  }

  /**
   * Parse feedback action callback from webhook body.
   */
  parseFeedbackAction(body: unknown): import('@claw/shared').FeedbackAction | null {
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
  }

  /**
   * Send a Feishu interactive card as a reply to a message.
   */
  private async sendFeishuCard(replyToMessageId: string, card: unknown): Promise<void> {
    const token = await this.getTenantAccessToken();

    const payload = JSON.stringify({
      content: JSON.stringify(card),
      msg_type: 'interactive',
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: `/open-apis/im/v1/messages/${replyToMessageId}/reply`,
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
                log.error('Feishu card send error', { code: result.code, msg: result.msg });
                reject(new Error(`Feishu card error: ${result.msg}`));
              } else {
                log.info('Feishu card sent', { messageId: replyToMessageId });
                resolve();
              }
            } catch (e) { reject(e); }
          });
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  async updateReply(msg: PlatformMessage, text: string, messageId?: string): Promise<string> {
    const ctx = msg.replyContext as { chatId: string; messageId: string };

    if (!messageId) {
      // First update: send as a new reply and return the new message_id
      const newMsgId = await this.sendFeishuReplyAndGetId(ctx.messageId, text);
      log.info('Streaming reply created', { chatId: ctx.chatId, newMsgId });
      return newMsgId;
    }

    // Subsequent updates: PATCH existing message
    await this.patchFeishuMessage(messageId, text);
    return messageId;
  }

  private decryptBody(encrypted: string): string {
    // Feishu encrypt_key decryption:
    // 1. Derive key: SHA256(encryptKey)
    // 2. Base64 decode the encrypted string
    // 3. First 16 bytes = IV, rest = ciphertext
    // 4. AES-256-CBC decrypt
    const key = crypto.createHash('sha256').update(this.encryptKey).digest();
    const buf = Buffer.from(encrypted, 'base64');
    const iv = buf.subarray(0, 16);
    const ciphertext = buf.subarray(16);
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    let decrypted = decipher.update(ciphertext, undefined, 'utf-8');
    decrypted += decipher.final('utf-8');
    return decrypted;
  }

  private async sendFeishuReplyAndGetId(replyToMessageId: string, text: string): Promise<string> {
    const token = await this.getTenantAccessToken();

    const payload = JSON.stringify({
      content: JSON.stringify({ text }),
      msg_type: 'text',
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: `/open-apis/im/v1/messages/${replyToMessageId}/reply`,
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
                reject(new Error(`Feishu API error: ${result.msg}`));
              } else {
                resolve(result.data?.message_id || '');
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

  private async patchFeishuMessage(messageId: string, text: string): Promise<void> {
    const token = await this.getTenantAccessToken();

    const payload = JSON.stringify({
      content: JSON.stringify({ text }),
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: `/open-apis/im/v1/messages/${messageId}`,
          method: 'PATCH',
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
                log.warn('Feishu PATCH message failed', { code: result.code, msg: result.msg, messageId });
                reject(new Error(`Feishu PATCH error: ${result.msg}`));
              } else {
                resolve();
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

  private async sendFeishuReply(messageId: string, text: string): Promise<void> {
    const token = await this.getTenantAccessToken();

    const payload = JSON.stringify({
      content: JSON.stringify({ text }),
      msg_type: 'text',
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'open.feishu.cn',
          path: `/open-apis/im/v1/messages/${messageId}/reply`,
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
                log.error('Feishu API error on reply', { code: result.code, msg: result.msg, messageId });
                reject(new Error(`Feishu API error: ${result.msg}`));
              } else {
                log.debug('Feishu API reply success', { messageId });
                resolve();
              }
            } catch (e) {
              log.error('Failed to parse Feishu reply response', { error: String(e), data: data.substring(0, 200) });
              reject(e);
            }
          });
        },
      );
      req.on('error', (err) => {
        log.error('Feishu reply request error', { error: err.message, messageId });
        reject(err);
      });
      req.write(payload);
      req.end();
    });
  }

  private async getTenantAccessToken(): Promise<string> {
    if (this.tenantAccessToken && Date.now() < this.tokenExpiresAt) {
      log.debug('Using cached tenant access token');
      return this.tenantAccessToken;
    }

    log.info('Refreshing tenant access token');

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
                log.error('Failed to get tenant access token', { code: result.code, msg: result.msg });
                reject(new Error(`Feishu token error: ${result.msg}`));
              } else {
                this.tenantAccessToken = result.tenant_access_token;
                // Expire 5 minutes early
                this.tokenExpiresAt = Date.now() + (result.expire - 300) * 1000;
                log.info('Tenant access token refreshed', { expiresIn: result.expire });
                resolve(this.tenantAccessToken);
              }
            } catch (e) {
              log.error('Failed to parse token response', { error: String(e) });
              reject(e);
            }
          });
        },
      );
      req.on('error', (err) => {
        log.error('Token request error', { error: err.message });
        reject(err);
      });
      req.write(payload);
      req.end();
    });
  }
}

function splitMessage(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      chunks.push(remaining);
      break;
    }
    // Try to split at newline
    let splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt <= 0) splitAt = limit;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, '');
  }
  return chunks;
}
