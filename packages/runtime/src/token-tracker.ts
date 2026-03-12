import { Logger, TokenBudgetConfig } from '@claw/shared';

const log = new Logger('token-tracker');

interface UsageBucket {
  inputTokens: number;
  outputTokens: number;
  resetAt: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export class TokenTracker {
  private readonly config: TokenBudgetConfig;
  /** Per-agent daily usage */
  private readonly agentUsage = new Map<string, UsageBucket>();
  /** Per-user daily usage */
  private readonly userUsage = new Map<string, UsageBucket>();

  constructor(config: Partial<TokenBudgetConfig> = {}) {
    this.config = {
      dailyTokensPerAgent: config.dailyTokensPerAgent ?? 0,
      warnThresholdPercent: config.warnThresholdPercent ?? 80,
    };

    log.info('TokenTracker initialized', {
      dailyTokensPerAgent: this.config.dailyTokensPerAgent,
      warnThresholdPercent: this.config.warnThresholdPercent,
    });
  }

  /**
   * Parse token usage from Claude Code JSON output.
   */
  parseTokenUsage(rawOutput: string): TokenUsage {
    try {
      const parsed = JSON.parse(rawOutput);
      const inputTokens = parsed.input_tokens || parsed.usage?.input_tokens || 0;
      const outputTokens = parsed.output_tokens || parsed.usage?.output_tokens || 0;
      return { inputTokens, outputTokens };
    } catch {
      return { inputTokens: 0, outputTokens: 0 };
    }
  }

  /**
   * Record token usage for an agent and user.
   */
  recordUsage(agentId: string, userId: string, usage: TokenUsage): void {
    const totalTokens = usage.inputTokens + usage.outputTokens;

    this.addToBucket(this.agentUsage, agentId, usage);
    this.addToBucket(this.userUsage, userId, usage);

    log.info('Token usage recorded', {
      agentId,
      userId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens,
    });

    // Check budget warnings
    if (this.config.dailyTokensPerAgent > 0) {
      const agentBucket = this.agentUsage.get(agentId);
      if (agentBucket) {
        const agentTotal = agentBucket.inputTokens + agentBucket.outputTokens;
        const pct = (agentTotal / this.config.dailyTokensPerAgent) * 100;

        if (pct >= 100) {
          log.warn('Agent daily token budget EXCEEDED', {
            agentId,
            usedTokens: agentTotal,
            budgetTokens: this.config.dailyTokensPerAgent,
            percentUsed: Math.round(pct),
          });
        } else if (pct >= this.config.warnThresholdPercent) {
          log.warn('Agent daily token budget warning', {
            agentId,
            usedTokens: agentTotal,
            budgetTokens: this.config.dailyTokensPerAgent,
            percentUsed: Math.round(pct),
          });
        }
      }
    }
  }

  /**
   * Check if an agent has exceeded its daily token budget.
   * Returns true if blocked (budget exceeded), false if allowed.
   */
  isBudgetExceeded(agentId: string): boolean {
    if (this.config.dailyTokensPerAgent <= 0) return false;

    const bucket = this.getOrCreateBucket(this.agentUsage, agentId);
    const total = bucket.inputTokens + bucket.outputTokens;
    return total >= this.config.dailyTokensPerAgent;
  }

  /**
   * Get current usage stats for an agent.
   */
  getAgentUsage(agentId: string): { inputTokens: number; outputTokens: number; budgetRemaining: number } {
    const bucket = this.getOrCreateBucket(this.agentUsage, agentId);
    const total = bucket.inputTokens + bucket.outputTokens;
    const budgetRemaining = this.config.dailyTokensPerAgent > 0
      ? Math.max(0, this.config.dailyTokensPerAgent - total)
      : -1; // unlimited
    return {
      inputTokens: bucket.inputTokens,
      outputTokens: bucket.outputTokens,
      budgetRemaining,
    };
  }

  private addToBucket(map: Map<string, UsageBucket>, key: string, usage: TokenUsage): void {
    const bucket = this.getOrCreateBucket(map, key);
    bucket.inputTokens += usage.inputTokens;
    bucket.outputTokens += usage.outputTokens;
  }

  private getOrCreateBucket(map: Map<string, UsageBucket>, key: string): UsageBucket {
    let bucket = map.get(key);
    const now = Date.now();

    if (!bucket || now >= bucket.resetAt) {
      bucket = {
        inputTokens: 0,
        outputTokens: 0,
        resetAt: this.getNextMidnightUtc(),
      };
      map.set(key, bucket);
    }

    return bucket;
  }

  private getNextMidnightUtc(): number {
    const now = new Date();
    const tomorrow = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0, 0, 0, 0,
    ));
    return tomorrow.getTime();
  }
}
