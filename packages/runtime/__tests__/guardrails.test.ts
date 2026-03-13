import { checkGuardrails } from '../src/guardrail-checker';
import type { GuardrailConfig } from '@claw/shared';

describe('checkGuardrails', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeConfig(overrides?: Partial<GuardrailConfig>): GuardrailConfig {
    return {
      outputMustContain: [],
      outputMustNotContain: [],
      maxResponseLength: 0,
      onViolation: 'warn',
      ...overrides,
    };
  }

  it('passes when output meets all rules', () => {
    const config = makeConfig({
      outputMustContain: [{ pattern: 'hello', message: 'Must greet' }],
      outputMustNotContain: [{ pattern: 'password', message: 'No passwords' }],
      maxResponseLength: 1000,
    });

    const result = checkGuardrails('hello world', config);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('detects must_not_contain violations', () => {
    const config = makeConfig({
      outputMustNotContain: [
        { pattern: 'secret\\s+key', message: 'No secret keys allowed' },
      ],
    });

    const result = checkGuardrails('Here is your secret key: abc123', config);
    expect(result.passed).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0].ruleType).toBe('must_not_contain');
    expect(result.violations[0].message).toBe('No secret keys allowed');
  });

  it('detects must_contain violations when no pattern matches', () => {
    const config = makeConfig({
      outputMustContain: [
        { pattern: 'disclaimer', message: 'Must include disclaimer' },
        { pattern: 'warning', message: 'Must include warning' },
      ],
    });

    const result = checkGuardrails('Just a normal response', config);
    expect(result.passed).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0].ruleType).toBe('must_contain');
  });

  it('passes must_contain when at least one pattern matches (OR semantics)', () => {
    const config = makeConfig({
      outputMustContain: [
        { pattern: 'disclaimer', message: 'Must include disclaimer' },
        { pattern: 'warning', message: 'Must include warning' },
      ],
    });

    const result = checkGuardrails('This has a warning in it', config);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('detects max_length violations', () => {
    const config = makeConfig({
      maxResponseLength: 10,
    });

    const result = checkGuardrails('This response is definitely too long', config);
    expect(result.passed).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0].ruleType).toBe('max_length');
    expect(result.violations[0].message).toContain('exceeds maximum');
  });

  it('allows unlimited length when maxResponseLength is 0', () => {
    const config = makeConfig({
      maxResponseLength: 0,
    });

    const result = checkGuardrails('A'.repeat(100000), config);
    expect(result.passed).toBe(true);
  });

  it('uses case-insensitive matching for patterns', () => {
    const config = makeConfig({
      outputMustNotContain: [
        { pattern: 'SECRET', message: 'No secrets' },
      ],
    });

    const result = checkGuardrails('This contains a secret value', config);
    expect(result.passed).toBe(false);
  });

  it('handles invalid regex patterns gracefully', () => {
    const config = makeConfig({
      outputMustNotContain: [
        { pattern: '[invalid(', message: 'Bad regex' },
      ],
    });

    // Should not throw, just skip the invalid pattern
    const result = checkGuardrails('some output', config);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('reports multiple violations at once', () => {
    const config = makeConfig({
      outputMustNotContain: [
        { pattern: 'password', message: 'No passwords' },
        { pattern: 'api_key', message: 'No API keys' },
      ],
      maxResponseLength: 10,
    });

    const result = checkGuardrails('password and api_key in long text', config);
    expect(result.passed).toBe(false);
    expect(result.violations.length).toBeGreaterThanOrEqual(2);
  });

  it('passes with empty config (no rules)', () => {
    const config = makeConfig();
    const result = checkGuardrails('anything goes', config);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('handles empty output string', () => {
    const config = makeConfig({
      outputMustContain: [{ pattern: 'required', message: 'Must have required' }],
    });

    const result = checkGuardrails('', config);
    expect(result.passed).toBe(false);
  });
});
