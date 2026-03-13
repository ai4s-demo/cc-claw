import * as http from 'http';
import { Logger } from '@claw/shared';
import { PlatformAdapter, PlatformMessage } from './types';

const log = new Logger('teams');

const TEAMS_MESSAGE_CHAR_LIMIT = 4000;

export interface TeamsAdapterOptions {
  appId: string;
  appPassword: string;
  defaultAgentId: string;
}

/**
 * Microsoft Teams adapter using Bot Framework SDK (botbuilder).
 *
 * The Bot Framework adapter handles its own HTTP request/response lifecycle,
 * so the server route must pass the raw req/res objects without pre-parsing the body.
 */
export class TeamsAdapter implements PlatformAdapter {
  readonly platform = 'teams';
  /** Bot Framework requires special handling: raw req/res, no pre-parsed body */
  readonly requiresRawHttp = true;
  private readonly defaultAgentId: string;
  private adapter: any;
  private readonly appId: string;
  private readonly appPassword: string;

  constructor(options: TeamsAdapterOptions) {
    this.appId = options.appId;
    this.appPassword = options.appPassword;
    this.defaultAgentId = options.defaultAgentId;

    log.info('Teams adapter initialized', {
      appId: this.appId,
      defaultAgentId: this.defaultAgentId,
    });

    this.initBotFramework();
  }

  private initBotFramework(): void {
    try {
      // Dynamic import to avoid hard dependency if botbuilder is not installed
       
      const { CloudAdapter, ConfigurationBotFrameworkAuthentication } = require('botbuilder');

      const botAuth = new ConfigurationBotFrameworkAuthentication({
        MicrosoftAppId: this.appId,
        MicrosoftAppPassword: this.appPassword,
        MicrosoftAppType: 'SingleTenant',
      });

      this.adapter = new CloudAdapter(botAuth);

      this.adapter.onTurnError = async (context: any, error: Error) => {
        log.error('Bot Framework turn error', {
          error: error.message,
          stack: error.stack?.substring(0, 500),
          userId: context.activity?.from?.id,
        });
        try {
          await context.sendActivity('An internal error occurred. Please try again later.');
        } catch (sendErr) {
          log.error('Failed to send error reply', { error: String(sendErr) });
        }
      };

      log.info('Bot Framework CloudAdapter created');
    } catch (err) {
      log.error('Failed to initialize Bot Framework SDK. Install botbuilder: npm install botbuilder', {
        error: String(err),
      });
      throw err;
    }
  }

  async handleWebhook(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    _body: unknown,
  ): Promise<PlatformMessage | null> {
    log.info('Teams webhook received', { url: req.url, method: req.method });

    return new Promise<PlatformMessage | null>((resolve) => {
      this.adapter.process(req, res, async (context: any) => {
        const activity = context.activity;

        log.info('Teams activity received', {
          type: activity.type,
          from: activity.from?.id,
          fromName: activity.from?.name,
          conversationId: activity.conversation?.id,
          channelId: activity.channelId,
        });

        // Only handle message activities with text
        if (activity.type !== 'message' || !activity.text?.trim()) {
          log.debug('Ignoring non-message or empty activity', { type: activity.type });
          resolve(null);
          return;
        }

        // Strip @mentions - Teams prepends the bot name as <at>BotName</at>
        let text = activity.text || '';
        text = text.replace(/<at>.*?<\/at>/gi, '').trim();

        if (!text) {
          log.debug('Empty message after stripping mentions, ignoring');
          resolve(null);
          return;
        }

        const platformMsg: PlatformMessage = {
          text,
          userId: activity.from?.id || '',
          userName: activity.from?.name || '',
          conversationId: activity.conversation?.id || '',
          platform: this.platform,
          agentId: this.defaultAgentId,
          replyContext: {
            context,
            conversationRef: {
              activityId: activity.id,
              user: activity.from,
              bot: activity.recipient,
              conversation: activity.conversation,
              channelId: activity.channelId,
              serviceUrl: activity.serviceUrl,
            },
          },
        };

        log.info('Teams message parsed', {
          userId: platformMsg.userId,
          userName: platformMsg.userName,
          conversationId: platformMsg.conversationId,
          agentId: platformMsg.agentId,
          textLength: text.length,
          textPreview: text.substring(0, 80),
        });

        resolve(platformMsg);
      }).catch((err: Error) => {
        log.error('Bot Framework process error', { error: err.message });
        resolve(null);
      });
    });
  }

  async sendTyping(msg: PlatformMessage): Promise<void> {
    const { context } = msg.replyContext as { context: any };
    try {
      await context.sendActivity({ type: 'typing' });
      log.debug('Typing indicator sent', { userId: msg.userId });
    } catch (err) {
      log.warn('Failed to send typing indicator', { error: String(err), userId: msg.userId });
    }
  }

  async sendReply(msg: PlatformMessage, text: string): Promise<void> {
    const { context } = msg.replyContext as { context: any };

    log.info('Sending Teams reply', {
      userId: msg.userId,
      conversationId: msg.conversationId,
      textLength: text.length,
    });

    const chunks = splitMessage(text, TEAMS_MESSAGE_CHAR_LIMIT);
    if (chunks.length > 1) {
      log.info('Splitting long message', { totalLength: text.length, chunks: chunks.length });
    }

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      try {
        await context.sendActivity(chunk);
        log.debug('Chunk sent', { chunkIndex: i, chunkLength: chunk.length });
      } catch (err) {
        log.error('Failed to send reply chunk', {
          chunkIndex: i,
          error: String(err),
          userId: msg.userId,
        });
        throw err;
      }
    }

    log.info('Reply sent successfully', {
      userId: msg.userId,
      chunks: chunks.length,
    });
  }

  /**
   * Send an interactive feedback card (stub - not implemented for Teams yet).
   */
  async sendFeedbackCard(_msg: PlatformMessage, _agentResponse: string): Promise<string> {
    const crypto = require('crypto');
    log.debug('sendFeedbackCard not implemented for Teams');
    return crypto.randomUUID(); // Return dummy ID for logging
  }

  /**
   * Parse feedback action callback (stub - not implemented for Teams yet).
   */
  parseFeedbackAction(_body: unknown): import('@claw/shared').FeedbackAction | null {
    return null; // Not implemented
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
    let splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt <= 0) splitAt = limit;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, '');
  }
  return chunks;
}
