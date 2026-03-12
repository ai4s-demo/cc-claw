import * as http from 'http';

// ─── Platform Message ───────────────────────────────────────────────

/**
 * Platform-agnostic message context.
 * Each adapter converts platform-specific payloads into this format.
 */
export interface PlatformMessage {
  text: string;
  userId: string;
  userName: string;
  conversationId: string;
  platform: string;
  /** Target agent for multi-agent routing */
  agentId: string;
  /** Opaque context each adapter needs to send replies */
  replyContext: unknown;
}

// ─── Platform Adapter ───────────────────────────────────────────────

/**
 * Common interface for all chat platform adapters (Feishu, Slack, etc.).
 */
export interface PlatformAdapter {
  readonly platform: string;

  /**
   * Handle an incoming HTTP webhook request.
   * Returns null if the request is not a user message (e.g. challenge, health).
   */
  handleWebhook(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: unknown,
  ): Promise<PlatformMessage | null>;

  /** Send a typing / processing indicator */
  sendTyping(msg: PlatformMessage): Promise<void>;

  /** Send a text reply back to the user */
  sendReply(msg: PlatformMessage, text: string): Promise<void>;

  /** Update an existing reply message (for progressive streaming). Returns a message ID for subsequent updates. */
  updateReply?(msg: PlatformMessage, text: string, messageId?: string): Promise<string>;
}

// ─── Agent Config ───────────────────────────────────────────────────

export interface AgentConfig {
  /** Unique identifier for the agent, e.g. "ops-assistant" */
  name: string;
  /** Bedrock model ID, e.g. "us.anthropic.claude-sonnet-4-6-v1" */
  model: string;
  /** Allowed tools string passed to Claude Code */
  allowedTools: string;
  /** Timeout for a single query in milliseconds */
  timeoutMs: number;
  /** Working directory for the agent */
  workDir: string;
  /** Optional system prompt override */
  systemPrompt?: string;
  /** Optional MCP config path */
  mcpConfigPath?: string;
  /** Max conversation turns */
  maxTurns?: number;
  /** Skip permission prompts (use with caution in controlled environments) */
  dangerouslySkipPermissions?: boolean;
}

// ─── Session Entry ──────────────────────────────────────────────────

export interface SessionEntry {
  sessionId: string;
  lastActiveAt: number;
}

// ─── Audit Entry ────────────────────────────────────────────────────

export interface AuditEntry {
  platform: string;
  agentId: string;
  userId: string;
  userName: string;
  query: string;
  responseLength: number;
  durationMs: number;
  success: boolean;
  error?: string;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
}

// ─── Rate Limit Config ──────────────────────────────────────────────

export interface RateLimitConfig {
  /** Max requests per user per minute */
  perUserPerMinute: number;
  /** Max concurrent queries per agent */
  perAgentConcurrent: number;
}

// ─── Token Budget Config ────────────────────────────────────────────

export interface TokenBudgetConfig {
  /** Daily token budget per agent (0 = unlimited) */
  dailyTokensPerAgent: number;
  /** Warn at this percentage of daily budget */
  warnThresholdPercent: number;
}

// ─── Circuit Breaker Config ─────────────────────────────────────────

export interface CircuitBreakerState {
  failures: number;
  lastFailureAt: number;
  isOpen: boolean;
}
