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

  /**
   * Send an interactive feedback card with thumbs up/down buttons.
   * Platform-specific implementation (e.g., Feishu interactive card, Slack blocks).
   * Returns a unique feedback query ID for tracking.
   *
   * @param msg - Platform message context
   * @param agentResponse - The agent's response text (for context in callback)
   * @returns feedbackQueryId - Unique identifier for this feedback request
   */
  sendFeedbackCard?(msg: PlatformMessage, agentResponse: string): Promise<string>;

  /**
   * Parse feedback action callback from webhook body.
   * Returns null if not a feedback action.
   *
   * @param body - Raw webhook body
   * @returns FeedbackAction or null
   */
  parseFeedbackAction?(body: unknown): FeedbackAction | null;

  /**
   * Optional: Connect to the platform (e.g., establish WebSocket connection).
   * Used by WebSocket-based adapters.
   */
  connect?(): Promise<void>;

  /**
   * Optional: Disconnect from the platform gracefully.
   * Used by WebSocket-based adapters.
   */
  disconnect?(): Promise<void>;
}

// ─── Knowledge File Metadata ────────────────────────────────────────

export interface KnowledgeFileMeta {
  /** Relative filename within knowledge/ directory */
  fileName: string;
  /** 1 = inject summary, 2 = list name + description, 3 = hidden (discover via Grep) */
  tier: 1 | 2 | 3;
  /** One-line summary. Required for tier 1, recommended for tier 2. */
  summary: string;
  /** Search keywords for relevance matching (future use) */
  keywords: string[];
  /** File size in bytes (for logging/debugging) */
  sizeBytes: number;
}

// ─── Guardrail Config ──────────────────────────────────────────────

export type ViolationAction = 'warn' | 'block' | 'retry';

export interface GuardrailPattern {
  /** Regex pattern string (will be compiled with RegExp) */
  pattern: string;
  /** Human-readable message explaining why this pattern matters */
  message: string;
}

export interface GuardrailConfig {
  /** Output must match at least one of these patterns to pass (OR semantics) */
  outputMustContain: GuardrailPattern[];
  /** Output must NOT match any of these patterns */
  outputMustNotContain: GuardrailPattern[];
  /** Maximum response length in characters. 0 = unlimited. */
  maxResponseLength: number;
  /** What to do when a guardrail is violated */
  onViolation: ViolationAction;
}

export interface GuardrailViolation {
  /** Which rule type was violated */
  ruleType: 'must_contain' | 'must_not_contain' | 'max_length';
  /** The pattern that triggered (or 'max_response_length' for length) */
  pattern: string;
  /** The human-readable violation message */
  message: string;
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
  /** Parsed knowledge file metadata, populated by agent-loader */
  knowledgeFiles?: KnowledgeFileMeta[];
  /** Optional guardrail configuration for output validation */
  guardrails?: GuardrailConfig;
  /** Memory system configuration */
  memory?: MemoryConfig;

  /**
   * Optional output schema for structured output validation.
   * If specified, agent output is validated before sending.
   */
  outputSchema?: OutputSchemaConfig;

  /** Available sub-agents for orchestration (populated by agent-loader) */
  availableAgents?: AvailableAgent[];
  /** Referenced shared tools from the platform tool registry */
  sharedTools?: string[];
}

// ─── Agent Memory ──────────────────────────────────────────────────

export interface FailureRecord {
  /** Short description of the failure pattern */
  pattern: string;
  /** Operational lesson learned */
  lesson: string;
  /** When this was first observed */
  firstOccurredAt: string;
  /** When this was last observed */
  lastOccurredAt: string;
  /** How many times this has been observed */
  occurrences: number;
}

export interface OperationalPattern {
  /** Description of the pattern */
  description: string;
  /** Recommended approach */
  bestApproach: string;
  /** Confidence level */
  confidence: 'low' | 'medium' | 'high';
}

export interface AgentMemory {
  version: 1;
  lastUpdated: string;
  failures: FailureRecord[];
  patterns: OperationalPattern[];

  /**
   * User feedback history (max 30 most recent entries).
   * Positive feedback helps identify successful patterns.
   * Negative feedback highlights areas for improvement.
   */
  feedback?: FeedbackEntry[];
}

// ─── User Memory ───────────────────────────────────────────────────

export interface UserPreferences {
  language?: string;
  outputFormat?: string;
  verbosity?: string;
}

export interface UserContextEntry {
  key: string;
  value: string;
  setAt: string;
}

export interface RecentTopic {
  topic: string;
  lastMentioned: string;
}

export interface UserStats {
  totalQueries: number;
  avgResponseTimeMs: number;
  mostUsedSkills: string[];
}

export interface UserMemory {
  userId: string;
  displayName: string;
  lastActiveAt: string;
  preferences: UserPreferences;
  context: UserContextEntry[];
  recentTopics: RecentTopic[];
  stats: UserStats;
}

// ─── Memory Config ─────────────────────────────────────────────────

export interface MemoryConfig {
  enabled: boolean;
  /** Max chars for user context injection (default 500) */
  userContextMaxChars: number;
  /** Max chars for agent notes injection (default 1500) */
  agentNotesMaxChars: number;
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
  /** Guardrail violations detected on this query's output */
  guardrailViolations?: GuardrailViolation[];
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

// ─── Feedback Types ─────────────────────────────────────────────────

export interface FeedbackAction {
  /** Unique feedback query ID (generated by sendFeedbackCard) */
  feedbackQueryId: string;
  /** User who provided feedback */
  userId: string;
  /** Agent that generated the response */
  agentId: string;
  /** Sentiment: 'positive' | 'negative' */
  sentiment: 'positive' | 'negative';
  /** Original agent response text (for memory entry) */
  agentResponse: string;
  /** Original user query (for context) */
  userQuery: string;
}

export interface FeedbackEntry {
  /** When feedback was provided */
  timestamp: string;
  /** User query that prompted the response */
  query: string;
  /** Agent response (truncated to first 200 chars for storage) */
  response: string;
  /** 'positive' | 'negative' */
  sentiment: 'positive' | 'negative';
}

// ─── Output Schema Types ────────────────────────────────────────────

/**
 * JSON Schema subset for output validation.
 * Supports basic types, required fields, properties, items.
 */
export interface OutputSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean';
  required?: string[];
  properties?: Record<string, OutputSchema>;
  items?: OutputSchema;
  enum?: (string | number | boolean)[];
}

export interface OutputSchemaConfig {
  /** Parsed schema object */
  schema: OutputSchema;
  /** What to do on validation failure: 'warn' | 'block' */
  onViolation: 'warn' | 'block';
}

// ─── Shared Tool Metadata ──────────────────────────────────────────

export interface SharedToolMeta {
  /** Tool name (matches YAML filename without extension) */
  name: string;
  /** Tool type */
  type: 'rest-api' | 'database' | 'shell-script';
  /** Human-readable description */
  description: string;
  /** Tags for categorization and search */
  tags: string[];
  /** Semantic version */
  version: string;
  /** Brief summary of capabilities (endpoints/queries/scripts) */
  capabilities: string[];
}

// ─── Agent Builder Types ──────────────────────────────────────────

export type BuildStage = 'analyze' | 'design' | 'tools' | 'configure' | 'knowledge' | 'review' | 'deploy';
export type BuildStatus = 'pending' | 'running' | 'done' | 'error' | 'waiting';

export interface AgentBuildRequest {
  /** Natural language description of the desired agent */
  description: string;
  /** Optional: fork from existing agent or template */
  forkFrom?: string;
  /** Optional overrides */
  options?: {
    agentName?: string;
    model?: string;
  };
}

export interface AnalyzeResult {
  agentName: string;
  displayName: string;
  description: string;
  domain: string;
  capabilities: string[];
  constraints: string[];
  suggestedTemplate: string;
  suggestedBuiltinTools: string[];
  needsCustomTools: boolean;
  needsKnowledge: boolean;
  needsGuardrails: boolean;
  forkSource?: string;
}

export interface ToolsResult {
  reusedTools: Array<{ name: string; reason: string }>;
  newTools: Array<{
    name: string;
    type: 'rest-api' | 'database' | 'shell-script';
    scope: 'shared' | 'private';
    yaml: string;
    reason: string;
  }>;
  noToolsReason?: string;
}

export interface KnowledgeResult {
  knowledgeFiles: Array<{ filename: string; content: string }>;
  skillFiles: Array<{ filename: string; content: string }>;
}

export interface ReviewResult {
  summary: string;
  files: Array<{ path: string; content: string; action: 'create' | 'overwrite' }>;
  toolSummary: {
    reused: string[];
    newShared: string[];
    newPrivate: string[];
  };
  warnings: string[];
  score: number;
}

export interface BuildEvent {
  stage: BuildStage | 'waiting';
  status: BuildStatus;
  result?: unknown;
  error?: string;
}

export interface BuildState {
  buildId: string;
  request: AgentBuildRequest;
  status: BuildStatus;
  currentStage: BuildStage | 'waiting';
  analyzeResult?: AnalyzeResult;
  claudeMd?: string;
  toolsResult?: ToolsResult;
  configYaml?: string;
  knowledgeResult?: KnowledgeResult;
  reviewResult?: ReviewResult;
}

// ─── Agent Orchestration (P2) ───────────────────────────────────────

/**
 * Available sub-agent for orchestration.
 * Sub-agents are exposed as tools to orchestrator agents.
 */
export interface AvailableAgent {
  /** Sub-agent ID (must match agent directory name) */
  id: string;
  /** Description shown to orchestrator agent as tool description */
  description: string;
}

/**
 * Options for invoking a sub-agent through the internal API.
 */
export interface SubAgentQueryOptions {
  /** Target sub-agent ID */
  agentId: string;
  /** Message for the sub-agent */
  message: string;
  /** Orchestrator agent ID (for audit trail) */
  parentAgentId: string;
  /** Original user ID (for memory context) */
  userId: string;
  /** Original platform (for memory context) */
  platform: string;
  /** Remaining timeout budget in ms (optional) */
  timeoutMs?: number;
}

/**
 * Result from sub-agent invocation.
 */
export interface SubAgentQueryResult {
  /** Sub-agent response (truncated if needed) */
  text: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Whether result was truncated */
  truncated: boolean;
  /** Sub-agent ID (echo) */
  agentId: string;
}
