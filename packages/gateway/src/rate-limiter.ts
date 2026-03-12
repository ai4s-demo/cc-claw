import { Logger, RateLimitConfig } from '@claw/shared';

const log = new Logger('rate-limiter');

interface UserWindow {
  timestamps: number[];
}

export class RateLimiter {
  private readonly config: RateLimitConfig;
  private readonly userWindows = new Map<string, UserWindow>();
  private readonly agentConcurrency = new Map<string, number>();

  constructor(config: Partial<RateLimitConfig> = {}) {
    this.config = {
      perUserPerMinute: config.perUserPerMinute ?? 10,
      perAgentConcurrent: config.perAgentConcurrent ?? 3,
    };

    // Clean stale entries every 2 minutes
    setInterval(() => this.cleanup(), 2 * 60 * 1000).unref();

    log.info('RateLimiter initialized', {
      perUserPerMinute: this.config.perUserPerMinute,
      perAgentConcurrent: this.config.perAgentConcurrent,
    });
  }

  /**
   * Check if a user request is allowed. Returns null if allowed,
   * or a retry-after value in seconds if rate limited.
   */
  checkUserLimit(userId: string): number | null {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const cutoff = now - windowMs;

    let window = this.userWindows.get(userId);
    if (!window) {
      window = { timestamps: [] };
      this.userWindows.set(userId, window);
    }

    // Remove expired timestamps
    window.timestamps = window.timestamps.filter((ts) => ts > cutoff);

    if (window.timestamps.length >= this.config.perUserPerMinute) {
      const oldestInWindow = window.timestamps[0];
      const retryAfter = Math.ceil((oldestInWindow + windowMs - now) / 1000);
      log.warn('User rate limited', {
        userId,
        requestsInWindow: window.timestamps.length,
        limit: this.config.perUserPerMinute,
        retryAfterSeconds: retryAfter,
      });
      return retryAfter;
    }

    window.timestamps.push(now);
    return null;
  }

  /**
   * Check if an agent has capacity for a concurrent query.
   */
  checkAgentConcurrency(agentId: string): boolean {
    const current = this.agentConcurrency.get(agentId) || 0;
    if (current >= this.config.perAgentConcurrent) {
      log.warn('Agent concurrency limit reached', {
        agentId,
        current,
        limit: this.config.perAgentConcurrent,
      });
      return false;
    }
    return true;
  }

  /**
   * Increment agent concurrency counter. Call releaseAgent when done.
   */
  acquireAgent(agentId: string): void {
    const current = this.agentConcurrency.get(agentId) || 0;
    this.agentConcurrency.set(agentId, current + 1);
    log.debug('Agent acquired', { agentId, concurrency: current + 1 });
  }

  /**
   * Decrement agent concurrency counter.
   */
  releaseAgent(agentId: string): void {
    const current = this.agentConcurrency.get(agentId) || 0;
    this.agentConcurrency.set(agentId, Math.max(0, current - 1));
    log.debug('Agent released', { agentId, concurrency: Math.max(0, current - 1) });
  }

  private cleanup(): void {
    const cutoff = Date.now() - 60 * 1000;
    let cleaned = 0;
    for (const [userId, window] of this.userWindows) {
      window.timestamps = window.timestamps.filter((ts) => ts > cutoff);
      if (window.timestamps.length === 0) {
        this.userWindows.delete(userId);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      log.debug('Cleaned stale user rate limit entries', { cleaned });
    }
  }
}
