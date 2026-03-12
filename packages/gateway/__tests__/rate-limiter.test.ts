import { RateLimiter } from '../src/rate-limiter';

jest.useFakeTimers();

describe('RateLimiter', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    jest.useFakeTimers();
  });

  describe('per-user rate limit', () => {
    it('allows requests under the limit', () => {
      const limiter = new RateLimiter({ perUserPerMinute: 5 });

      for (let i = 0; i < 5; i++) {
        expect(limiter.checkUserLimit('user-1')).toBeNull();
      }
    });

    it('blocks requests over the limit', () => {
      const limiter = new RateLimiter({ perUserPerMinute: 3 });

      expect(limiter.checkUserLimit('user-1')).toBeNull();
      expect(limiter.checkUserLimit('user-1')).toBeNull();
      expect(limiter.checkUserLimit('user-1')).toBeNull();

      // 4th request should be blocked
      const retryAfter = limiter.checkUserLimit('user-1');
      expect(retryAfter).not.toBeNull();
      expect(retryAfter).toBeGreaterThan(0);
    });

    it('isolates rate limits per user', () => {
      const limiter = new RateLimiter({ perUserPerMinute: 2 });

      expect(limiter.checkUserLimit('user-1')).toBeNull();
      expect(limiter.checkUserLimit('user-1')).toBeNull();
      // user-1 is at limit
      expect(limiter.checkUserLimit('user-1')).not.toBeNull();

      // user-2 should still be allowed
      expect(limiter.checkUserLimit('user-2')).toBeNull();
      expect(limiter.checkUserLimit('user-2')).toBeNull();
    });

    it('resets after the time window', () => {
      const limiter = new RateLimiter({ perUserPerMinute: 2 });

      expect(limiter.checkUserLimit('user-1')).toBeNull();
      expect(limiter.checkUserLimit('user-1')).toBeNull();
      expect(limiter.checkUserLimit('user-1')).not.toBeNull();

      // Advance time past the 1-minute window
      jest.advanceTimersByTime(61 * 1000);

      // Should be allowed again
      expect(limiter.checkUserLimit('user-1')).toBeNull();
    });

    it('returns retry-after in seconds', () => {
      const limiter = new RateLimiter({ perUserPerMinute: 1 });

      expect(limiter.checkUserLimit('user-1')).toBeNull();
      const retryAfter = limiter.checkUserLimit('user-1');

      expect(retryAfter).not.toBeNull();
      expect(typeof retryAfter).toBe('number');
      expect(retryAfter!).toBeGreaterThan(0);
      expect(retryAfter!).toBeLessThanOrEqual(60);
    });

    it('uses default limit of 10 when not configured', () => {
      const limiter = new RateLimiter();

      for (let i = 0; i < 10; i++) {
        expect(limiter.checkUserLimit('user-1')).toBeNull();
      }
      expect(limiter.checkUserLimit('user-1')).not.toBeNull();
    });
  });

  describe('per-agent concurrent limit', () => {
    it('allows concurrent queries under the limit', () => {
      const limiter = new RateLimiter({ perAgentConcurrent: 3 });

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
      limiter.acquireAgent('agent-1');

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
      limiter.acquireAgent('agent-1');

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
      limiter.acquireAgent('agent-1');

      // 4th should be blocked
      expect(limiter.checkAgentConcurrency('agent-1')).toBe(false);
    });

    it('releases agent concurrency slot', () => {
      const limiter = new RateLimiter({ perAgentConcurrent: 1 });

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
      limiter.acquireAgent('agent-1');

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(false);

      limiter.releaseAgent('agent-1');

      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
    });

    it('isolates concurrency per agent', () => {
      const limiter = new RateLimiter({ perAgentConcurrent: 1 });

      limiter.acquireAgent('agent-1');
      expect(limiter.checkAgentConcurrency('agent-1')).toBe(false);

      // Different agent should still be available
      expect(limiter.checkAgentConcurrency('agent-2')).toBe(true);
    });

    it('release does not go below zero', () => {
      const limiter = new RateLimiter({ perAgentConcurrent: 1 });

      // Release without acquire should be safe
      limiter.releaseAgent('agent-1');
      limiter.releaseAgent('agent-1');

      // Should still allow 1
      expect(limiter.checkAgentConcurrency('agent-1')).toBe(true);
    });

    it('uses default concurrency of 3 when not configured', () => {
      const limiter = new RateLimiter();

      for (let i = 0; i < 3; i++) {
        limiter.acquireAgent('agent-1');
      }
      expect(limiter.checkAgentConcurrency('agent-1')).toBe(false);
    });
  });
});
