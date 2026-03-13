import { GuardrailConfig, GuardrailViolation, Logger, OutputSchema } from '@claw/shared';

const log = new Logger('guardrail');

export interface GuardrailResult {
  passed: boolean;
  violations: GuardrailViolation[];
}

/**
 * Check agent output against guardrail rules.
 * Returns a result indicating whether the output passed all checks.
 */
export function checkGuardrails(
  output: string,
  config: GuardrailConfig,
): GuardrailResult {
  const violations: GuardrailViolation[] = [];

  // 1. Check max_response_length
  if (config.maxResponseLength > 0 && output.length > config.maxResponseLength) {
    violations.push({
      ruleType: 'max_length',
      pattern: `max_response_length: ${config.maxResponseLength}`,
      message: `Response length (${output.length}) exceeds maximum (${config.maxResponseLength})`,
    });
  }

  // 2. Check output_must_not_contain (blocklist)
  for (const rule of config.outputMustNotContain) {
    try {
      const regex = new RegExp(rule.pattern, 'i');
      if (regex.test(output)) {
        violations.push({
          ruleType: 'must_not_contain',
          pattern: rule.pattern,
          message: rule.message,
        });
      }
    } catch {
      log.warn('Invalid regex in must_not_contain guardrail, skipping', { pattern: rule.pattern });
    }
  }

  // 3. Check output_must_contain (at least one pattern must match - OR semantics)
  if (config.outputMustContain.length > 0) {
    const anyMatch = config.outputMustContain.some(rule => {
      try {
        return new RegExp(rule.pattern, 'i').test(output);
      } catch {
        log.warn('Invalid regex in must_contain guardrail, skipping', { pattern: rule.pattern });
        return false;
      }
    });

    if (!anyMatch) {
      const rule = config.outputMustContain[0];
      violations.push({
        ruleType: 'must_contain',
        pattern: rule.pattern,
        message: rule.message,
      });
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate data against a JSON Schema subset.
 * Lightweight validation without external dependencies.
 *
 * @param data - Parsed JSON data to validate
 * @param schema - OutputSchema definition
 * @returns SchemaValidationResult with errors
 */
export function validateSchema(data: unknown, schema: OutputSchema): SchemaValidationResult {
  const errors: string[] = [];

  function validate(value: unknown, s: OutputSchema, path: string): void {
    // Type check
    const actualType = Array.isArray(value) ? 'array' : typeof value;

    if (s.type === 'object' && actualType !== 'object') {
      errors.push(`${path}: expected object, got ${actualType}`);
      return;
    }
    if (s.type === 'array' && !Array.isArray(value)) {
      errors.push(`${path}: expected array, got ${actualType}`);
      return;
    }
    if (s.type !== 'object' && s.type !== 'array' && actualType !== s.type) {
      errors.push(`${path}: expected ${s.type}, got ${actualType}`);
      return;
    }

    // Enum check
    if (s.enum && !s.enum.includes(value as any)) {
      errors.push(`${path}: value must be one of [${s.enum.join(', ')}]`);
    }

    // Object validation
    if (s.type === 'object' && typeof value === 'object' && value !== null) {
      const obj = value as Record<string, unknown>;

      // Required fields
      if (s.required) {
        for (const key of s.required) {
          if (!(key in obj)) {
            errors.push(`${path}: missing required field "${key}"`);
          }
        }
      }

      // Properties
      if (s.properties) {
        for (const [key, propSchema] of Object.entries(s.properties)) {
          if (key in obj) {
            validate(obj[key], propSchema, `${path}.${key}`);
          }
        }
      }
    }

    // Array validation
    if (s.type === 'array' && Array.isArray(value) && s.items) {
      value.forEach((item, i) => {
        validate(item, s.items!, `${path}[${i}]`);
      });
    }
  }

  validate(data, schema, 'root');

  return {
    valid: errors.length === 0,
    errors,
  };
}
