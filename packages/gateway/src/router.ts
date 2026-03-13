import { PlatformMessage, Logger } from '@claw/shared';

const log = new Logger('router');

export interface RoutingRule {
  match: { platform?: string; channel?: string; keyword?: string };
  agentId: string;
}

/** Channel (group) → agent binding */
export interface ChannelBinding {
  channelId: string;
  agentId: string;
  label?: string; // Display name like "SA讨论群"
}

/**
 * Result of parsing a user message for commands.
 */
export interface ParsedCommand {
  type: 'help' | 'new' | 'switch' | 'agents' | 'remember' | 'forget' | 'message';
  agentId?: string;
  key?: string;
  text: string; // Remaining text after command is stripped
}

export class MessageRouter {
  private readonly defaultAgentId: string;
  private readonly rules: RoutingRule[];
  private readonly availableAgents: Set<string>;
  private readonly channelBindings = new Map<string, string>(); // channelId → agentId
  /** Per-user agent override (set by /switch or card click) */
  private readonly userAgentOverride = new Map<string, string>(); // "platform:userId" → agentId

  constructor(defaultAgentId: string, availableAgents: string[], rules: RoutingRule[] = []) {
    this.defaultAgentId = defaultAgentId;
    this.rules = rules;
    this.availableAgents = new Set(availableAgents);
    log.info('Router initialized', {
      defaultAgentId,
      availableAgents,
      ruleCount: rules.length,
    });
  }

  getAvailableAgents(): string[] {
    return Array.from(this.availableAgents);
  }

  getDefaultAgentId(): string {
    return this.defaultAgentId;
  }

  /** Set channel → agent binding */
  bindChannel(channelId: string, agentId: string): void {
    if (!this.availableAgents.has(agentId)) {
      log.warn('Binding to unknown agent', { channelId, agentId });
    }
    this.channelBindings.set(channelId, agentId);
    log.info('Channel bound to agent', { channelId, agentId });
  }

  /** Set per-user agent override */
  setUserAgent(platform: string, userId: string, agentId: string): void {
    const key = `${platform}:${userId}`;
    this.userAgentOverride.set(key, agentId);
    log.info('User agent override set', { key, agentId });
  }

  /** Clear per-user agent override */
  clearUserAgent(platform: string, userId: string): void {
    const key = `${platform}:${userId}`;
    this.userAgentOverride.delete(key);
  }

  /**
   * Parse user message for slash commands.
   * Recognized commands: /help, /new, /agents, /<agent-name> <message>
   */
  parseCommand(msg: PlatformMessage): ParsedCommand {
    const text = msg.text.trim();

    if (text === '/help' || text === '帮助') {
      return { type: 'help', text: '' };
    }
    if (text === '/new' || text === '/reset' || text === '新对话') {
      return { type: 'new', text: '' };
    }
    if (text === '/agents' || text === '切换') {
      return { type: 'agents', text: '' };
    }

    // /remember <key> <value>
    if (text.startsWith('/remember ')) {
      const rest = text.slice('/remember '.length).trim();
      const spaceIdx = rest.indexOf(' ');
      if (spaceIdx > 0) {
        return {
          type: 'remember',
          key: rest.slice(0, spaceIdx),
          text: rest.slice(spaceIdx + 1),
        };
      }
    }

    // /forget
    if (text === '/forget' || text === '/forget all') {
      return { type: 'forget', text: '' };
    }

    // Check for /<agent-name> prefix
    const slashMatch = text.match(/^\/(\S+)\s*(.*)/s);
    if (slashMatch) {
      const candidate = slashMatch[1];
      if (this.availableAgents.has(candidate)) {
        return {
          type: 'switch',
          agentId: candidate,
          text: slashMatch[2] || '',
        };
      }
    }

    return { type: 'message', text };
  }

  /**
   * Determine which agent should handle a given message.
   * Priority: message.agentId > user override > channel binding > rules > default
   */
  route(msg: PlatformMessage): string {
    // If message already has an agentId set by the adapter, use it (if valid)
    if (msg.agentId && this.availableAgents.has(msg.agentId)) {
      log.debug('Using agent from message', { agentId: msg.agentId, userId: msg.userId });
      return msg.agentId;
    }

    // Check per-user override
    const userKey = `${msg.platform}:${msg.userId}`;
    const userOverride = this.userAgentOverride.get(userKey);
    if (userOverride && this.availableAgents.has(userOverride)) {
      log.debug('Using user override agent', { agentId: userOverride, userId: msg.userId });
      return userOverride;
    }

    // Check channel binding
    const channelAgent = this.channelBindings.get(msg.conversationId);
    if (channelAgent && this.availableAgents.has(channelAgent)) {
      log.debug('Using channel-bound agent', { agentId: channelAgent, channelId: msg.conversationId });
      return channelAgent;
    }

    // Apply routing rules in order
    for (const rule of this.rules) {
      if (this.matchesRule(msg, rule)) {
        log.info('Routing rule matched', {
          agentId: rule.agentId,
          rule: rule.match,
          userId: msg.userId,
        });
        return rule.agentId;
      }
    }

    // Fall back to default
    log.debug('Using default agent', { agentId: this.defaultAgentId, userId: msg.userId });
    return this.defaultAgentId;
  }

  private matchesRule(msg: PlatformMessage, rule: RoutingRule): boolean {
    const { platform, channel, keyword } = rule.match;
    if (platform && msg.platform !== platform) return false;
    if (channel && msg.conversationId !== channel) return false;
    if (keyword && !msg.text.includes(keyword)) return false;
    return true;
  }
}
