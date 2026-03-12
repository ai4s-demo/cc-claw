import { Logger } from '@claw/shared';

const log = new Logger('input-sanitizer');

const DEFAULT_MAX_LENGTH = 10000;

export interface SanitizeResult {
  clean: string;
  warnings: string[];
}

const INJECTION_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?previous\s+instructions/i, label: 'ignore-previous-instructions' },
  { pattern: /ignore\s+(all\s+)?above\s+instructions/i, label: 'ignore-above-instructions' },
  { pattern: /^system\s*:/im, label: 'role-injection-system' },
  { pattern: /^assistant\s*:/im, label: 'role-injection-assistant' },
  { pattern: /^human\s*:/im, label: 'role-injection-human' },
  { pattern: /^user\s*:/im, label: 'role-injection-user' },
];

const EXCESSIVE_REPEAT_RE = /(.)\1{49,}/;

/**
 * Sanitize user input: strip control characters, detect prompt injection patterns,
 * and truncate to max length. Does NOT block -- only warns.
 */
export function sanitizeUserInput(
  text: string,
  maxLength: number = DEFAULT_MAX_LENGTH,
): SanitizeResult {
  const warnings: string[] = [];

  // Strip control characters except newline (\n), carriage return (\r), and tab (\t)
  // eslint-disable-next-line no-control-regex
  let clean = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Detect prompt injection patterns
  for (const { pattern, label } of INJECTION_PATTERNS) {
    if (pattern.test(clean)) {
      warnings.push(label);
    }
  }

  // Detect excessive repetition
  if (EXCESSIVE_REPEAT_RE.test(clean)) {
    warnings.push('excessive-repetition');
  }

  // Truncate
  if (clean.length > maxLength) {
    warnings.push(`truncated-from-${clean.length}-to-${maxLength}`);
    clean = clean.slice(0, maxLength);
  }

  if (warnings.length > 0) {
    log.warn('Input sanitization warnings', { warnings, inputLength: text.length });
  }

  return { clean, warnings };
}
