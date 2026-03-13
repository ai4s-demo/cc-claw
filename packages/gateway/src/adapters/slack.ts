import * as http from 'http';
import * as https from 'https';
import * as crypto from 'crypto';
import { PlatformAdapter, PlatformMessage, Logger } from '@claw/shared';

const log = new Logger('slack');

const SLACK_MESSAGE_CHAR_LIMIT = 4000;

export interface SlackAdapterOptions {
  botToken: string;
  signingSecret: string;
  allowedChannels?: string[];
  defaultAgentId: string;
}

export class SlackAdapter implements PlatformAdapter {
  readonly platform = 'slack';
  private readonly botToken: string;
  private readonly signingSecret: string;
  private readonly allowedChannels: Set<string> | null;
  private readonly defaultAgentId: string;
  /** Track seen event IDs for deduplication */
  private readonly seenEvents = new Map<string, number>();

  constructor(options: SlackAdapterOptions) {
    this.botToken = options.botToken;
    this.signingSecret = options.signingSecret;
    this.allowedChannels = options.allowedChannels?.length
      ? new Set(options.allowedChannels)
      : null;
    this.defaultAgentId = options.defaultAgentId;

    // Periodically clean old seen events (every 5 min, keep last 10 min)
    setInterval(() => this.cleanSeenEvents(), 5 * 60 * 1000);

    log.info('Slack adapter initialized', {
      defaultAgentId: this.defaultAgentId,
      hasAllowedChannels: !!this.allowedChannels,
      allowedChannelCount: this.allowedChannels?.size ?? 0,
    });
  }

  async handleWebhook(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: unknown,
  ): Promise<PlatformMessage | null> {
    const payload = body as Record<string, unknown>;

    // URL verification challenge
    if (payload.type === 'url_verification') {
      log.info('URL verification challenge received');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ challenge: payload.challenge }));
      return null;
    }

    // Verify Slack signature
    if (!this.verifySignature(req, payload)) {
      log.warn('Slack signature verification failed');
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid signature' }));
      return null;
    }

    // Deduplicate retries
    const retryNum = req.headers['x-slack-retry-num'];
    if (retryNum) {
      log.info('Slack retry detected, ignoring', { retryNum });
      res.writeHead(200);
      res.end();
      return null;
    }

    // Only handle event_callback
    if (payload.type !== 'event_callback') {
      log.debug('Ignoring non-event_callback payload', { type: payload.type });
      res.writeHead(200);
      res.end();
      return null;
    }

    const event = payload.event as Record<string, unknown> | undefined;
    if (!event) {
      log.debug('No event in payload, ignoring');
      res.writeHead(200);
      res.end();
      return null;
    }

    const eventId = payload.event_id as string | undefined;
    const eventType = event.type as string;

    log.info('Event received', { eventId, eventType, subtype: event.subtype });

    // Deduplicate by event_id
    if (eventId && this.seenEvents.has(eventId)) {
      log.info('Duplicate event_id, ignoring', { eventId });
      res.writeHead(200);
      res.end();
      return null;
    }
    if (eventId) {
      this.seenEvents.set(eventId, Date.now());
    }

    // Only handle message and app_mention events
    if (eventType !== 'message' && eventType !== 'app_mention') {
      log.debug('Ignoring non-message event', { eventType });
      res.writeHead(200);
      res.end();
      return null;
    }

    // Ignore bot messages and message subtypes (edits, deletes, etc.)
    if (event.bot_id || event.subtype) {
      log.debug('Ignoring bot message or subtype', { botId: event.bot_id, subtype: event.subtype });
      res.writeHead(200);
      res.end();
      return null;
    }

    const channel = event.channel as string;
    const userId = event.user as string;
    const text = (event.text as string || '').trim();
    const threadTs = event.thread_ts as string | undefined;
    const ts = event.ts as string;

    // Check allowed channels
    if (this.allowedChannels && !this.allowedChannels.has(channel)) {
      log.debug('Message from non-allowed channel, ignoring', { channel });
      res.writeHead(200);
      res.end();
      return null;
    }

    // Acknowledge immediately
    res.writeHead(200);
    res.end();

    // Strip @mentions (Slack format: <@U12345>)
    const cleanText = text.replace(/<@[A-Z0-9]+>/g, '').trim();

    if (!cleanText) {
      log.debug('Empty message after stripping mentions, ignoring');
      return null;
    }

    const platformMsg: PlatformMessage = {
      text: cleanText,
      userId,
      userName: userId,
      conversationId: channel,
      platform: this.platform,
      agentId: this.defaultAgentId,
      replyContext: { channel, threadTs: threadTs || ts },
    };

    log.info('Message parsed', {
      userId: platformMsg.userId,
      conversationId: platformMsg.conversationId,
      agentId: platformMsg.agentId,
      textLength: cleanText.length,
      textPreview: cleanText.substring(0, 80),
      isThread: !!threadTs,
    });

    return platformMsg;
  }

  async sendTyping(msg: PlatformMessage): Promise<void> {
    const ctx = msg.replyContext as { channel: string; threadTs: string };
    log.debug('Sending typing indicator (Processing... message)', { channel: ctx.channel });

    try {
      await this.postMessage(ctx.channel, ctx.threadTs, '_Processing..._');
      log.debug('Typing indicator sent');
    } catch (err) {
      log.warn('Failed to send typing indicator', { error: String(err) });
    }
  }

  async sendReply(msg: PlatformMessage, text: string): Promise<void> {
    const ctx = msg.replyContext as { channel: string; threadTs: string };

    log.info('Sending reply', {
      channel: ctx.channel,
      threadTs: ctx.threadTs,
      textLength: text.length,
    });

    const chunks = splitMessage(text, SLACK_MESSAGE_CHAR_LIMIT);
    if (chunks.length > 1) {
      log.info('Splitting long message', { totalLength: text.length, chunks: chunks.length });
    }

    for (let i = 0; i < chunks.length; i++) {
      await this.postMessage(ctx.channel, ctx.threadTs, chunks[i]);
      log.debug('Chunk sent', { chunkIndex: i, chunkLength: chunks[i].length });
    }

    log.info('Reply sent successfully', { channel: ctx.channel, chunks: chunks.length });
  }

  private verifySignature(req: http.IncomingMessage, _body: unknown): boolean {
    const timestamp = req.headers['x-slack-request-timestamp'] as string | undefined;
    const signature = req.headers['x-slack-signature'] as string | undefined;

    if (!timestamp || !signature) {
      log.warn('Missing Slack signature headers', {
        hasTimestamp: !!timestamp,
        hasSignature: !!signature,
      });
      return false;
    }

    // Reject requests older than 5 minutes
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - parseInt(timestamp, 10)) > 300) {
      log.warn('Slack request timestamp too old', { timestamp, now });
      return false;
    }

    // Use the raw body stored on the request by the server for correct HMAC verification.
    // Falling back to JSON.stringify if raw body is not available (should not happen in production).
    const rawBody = (req as unknown as Record<string, unknown>).rawBody as string
      || JSON.stringify(_body);
    const sigBasestring = `v0:${timestamp}:${rawBody}`;
    const hmac = crypto.createHmac('sha256', this.signingSecret);
    hmac.update(sigBasestring);
    const computed = `v0=${hmac.digest('hex')}`;

    const valid = crypto.timingSafeEqual(
      Buffer.from(computed),
      Buffer.from(signature),
    );

    if (!valid) {
      log.warn('Slack signature mismatch');
    } else {
      log.debug('Slack signature verified');
    }

    return valid;
  }

  private postMessage(channel: string, threadTs: string, text: string): Promise<void> {
    const payload = JSON.stringify({
      channel,
      text,
      thread_ts: threadTs,
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'slack.com',
          path: '/api/chat.postMessage',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${this.botToken}`,
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const result = JSON.parse(data);
              if (!result.ok) {
                log.error('Slack API error on postMessage', {
                  error: result.error,
                  channel,
                  threadTs,
                });
                reject(new Error(`Slack API error: ${result.error}`));
              } else {
                log.debug('Slack API postMessage success', { channel, ts: result.ts });
                resolve();
              }
            } catch (e) {
              log.error('Failed to parse Slack postMessage response', {
                error: String(e),
                data: data.substring(0, 200),
              });
              reject(e);
            }
          });
        },
      );
      req.on('error', (err) => {
        log.error('Slack postMessage request error', { error: err.message, channel });
        reject(err);
      });
      req.write(payload);
      req.end();
    });
  }

  /**
   * Send an interactive feedback card (stub - not implemented for Slack yet).
   */
  async sendFeedbackCard(_msg: PlatformMessage, _agentResponse: string): Promise<string> {
    log.debug('sendFeedbackCard not implemented for Slack');
    return crypto.randomUUID(); // Return dummy ID for logging
  }

  /**
   * Parse feedback action callback (stub - not implemented for Slack yet).
   */
  parseFeedbackAction(_body: unknown): import('@claw/shared').FeedbackAction | null {
    return null; // Not implemented
  }

  private cleanSeenEvents(): void {
    const cutoff = Date.now() - 10 * 60 * 1000;
    let cleaned = 0;
    for (const [id, ts] of this.seenEvents) {
      if (ts < cutoff) {
        this.seenEvents.delete(id);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      log.debug('Cleaned old seen events', { cleaned, remaining: this.seenEvents.size });
    }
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
