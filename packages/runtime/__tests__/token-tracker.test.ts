import { TokenTracker } from '../src/token-tracker';

describe('TokenTracker', () => {
  let stdoutSpy: jest.SpyInstance;
  let stderrSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    stderrSpy = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('parseTokenUsage', () => {
    it('parses top-level input_tokens and output_tokens', () => {
      const tracker = new TokenTracker();
      const usage = tracker.parseTokenUsage(
        JSON.stringify({ input_tokens: 100, output_tokens: 50, result: 'hello' }),
      );
      expect(usage.inputTokens).toBe(100);
      expect(usage.outputTokens).toBe(50);
    });

    it('parses nested usage object', () => {
      const tracker = new TokenTracker();
      const usage = tracker.parseTokenUsage(
        JSON.stringify({ usage: { input_tokens: 200, output_tokens: 80 }, result: 'hello' }),
      );
      expect(usage.inputTokens).toBe(200);
      expect(usage.outputTokens).toBe(80);
    });

    it('returns zeros for invalid JSON', () => {
      const tracker = new TokenTracker();
      const usage = tracker.parseTokenUsage('not valid json');
      expect(usage.inputTokens).toBe(0);
      expect(usage.outputTokens).toBe(0);
    });

    it('returns zeros when fields are missing', () => {
      const tracker = new TokenTracker();
      const usage = tracker.parseTokenUsage(JSON.stringify({ result: 'hello' }));
      expect(usage.inputTokens).toBe(0);
      expect(usage.outputTokens).toBe(0);
    });
  });

  describe('budget enforcement', () => {
    it('does not block when no budget is set (unlimited)', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 0 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 999999, outputTokens: 999999 });
      expect(tracker.isBudgetExceeded('agent-1')).toBe(false);
    });

    it('allows usage under the budget', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 200, outputTokens: 100 });
      expect(tracker.isBudgetExceeded('agent-1')).toBe(false);
    });

    it('blocks when budget is exceeded at 100%', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 500 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 300, outputTokens: 200 });
      expect(tracker.isBudgetExceeded('agent-1')).toBe(true);
    });

    it('blocks when usage exceeds budget with multiple recordings', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 400, outputTokens: 200 });
      expect(tracker.isBudgetExceeded('agent-1')).toBe(false);

      tracker.recordUsage('agent-1', 'user-2', { inputTokens: 300, outputTokens: 200 });
      // Now at 1100 total, exceeds 1000
      expect(tracker.isBudgetExceeded('agent-1')).toBe(true);
    });

    it('warns at 80% threshold (logs warning)', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000, warnThresholdPercent: 80 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 500, outputTokens: 350 });
      // At 850/1000 = 85%, should have logged a warning (warn level goes to stdout)
      const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(stdoutCalls.some((c: string) => c.includes('budget warning'))).toBe(true);
    });

    it('warns at 100% exceeded (logs exceeded)', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 500 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 300, outputTokens: 250 });
      // warn level goes to stdout in the Logger implementation
      const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(stdoutCalls.some((c: string) => c.includes('EXCEEDED'))).toBe(true);
    });

    it('does not warn under the threshold', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000, warnThresholdPercent: 80 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 100, outputTokens: 50 });
      // At 150/1000 = 15%, no warning
      const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(stdoutCalls.some((c: string) => c.includes('budget warning'))).toBe(false);
      expect(stdoutCalls.some((c: string) => c.includes('EXCEEDED'))).toBe(false);
    });
  });

  describe('daily reset', () => {
    it('resets usage bucket after midnight UTC', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 500 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 300, outputTokens: 200 });
      expect(tracker.isBudgetExceeded('agent-1')).toBe(true);

      // Mock time past next midnight UTC
      const originalNow = Date.now;
      const tomorrow = new Date();
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 2);
      Date.now = () => tomorrow.getTime();

      try {
        // After daily reset, budget should be available again
        expect(tracker.isBudgetExceeded('agent-1')).toBe(false);
      } finally {
        Date.now = originalNow;
      }
    });
  });

  describe('per-agent tracking', () => {
    it('tracks usage independently per agent', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 500 });

      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 300, outputTokens: 200 });
      tracker.recordUsage('agent-2', 'user-1', { inputTokens: 100, outputTokens: 50 });

      expect(tracker.isBudgetExceeded('agent-1')).toBe(true);
      expect(tracker.isBudgetExceeded('agent-2')).toBe(false);
    });

    it('returns usage stats for an agent', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 200, outputTokens: 100 });

      const stats = tracker.getAgentUsage('agent-1');
      expect(stats.inputTokens).toBe(200);
      expect(stats.outputTokens).toBe(100);
      expect(stats.budgetRemaining).toBe(700);
    });

    it('returns -1 for budgetRemaining when unlimited', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 0 });
      tracker.recordUsage('agent-1', 'user-1', { inputTokens: 100, outputTokens: 50 });

      const stats = tracker.getAgentUsage('agent-1');
      expect(stats.budgetRemaining).toBe(-1);
    });

    it('returns zero usage for unknown agent', () => {
      const tracker = new TokenTracker({ dailyTokensPerAgent: 1000 });
      const stats = tracker.getAgentUsage('nonexistent');
      expect(stats.inputTokens).toBe(0);
      expect(stats.outputTokens).toBe(0);
      expect(stats.budgetRemaining).toBe(1000);
    });
  });
});
