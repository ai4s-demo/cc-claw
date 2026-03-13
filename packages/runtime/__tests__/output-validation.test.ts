import { validateSchema } from '../src/guardrail-checker';
import type { OutputSchema } from '@claw/shared';

describe('validateSchema', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── Type Validation ────────────────────────────────────────────

  describe('type validation', () => {
    it('validates object type', () => {
      const schema: OutputSchema = { type: 'object' };
      const result = validateSchema({ foo: 'bar' }, schema);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('rejects non-object when object expected', () => {
      const schema: OutputSchema = { type: 'object' };
      const result = validateSchema('not an object', schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root: expected object, got string');
    });

    it('validates array type', () => {
      const schema: OutputSchema = { type: 'array' };
      const result = validateSchema([1, 2, 3], schema);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('rejects non-array when array expected', () => {
      const schema: OutputSchema = { type: 'array' };
      const result = validateSchema({ length: 3 }, schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root: expected array, got object');
    });

    it('validates string type', () => {
      const schema: OutputSchema = { type: 'string' };
      const result = validateSchema('hello', schema);
      expect(result.valid).toBe(true);
    });

    it('validates number type', () => {
      const schema: OutputSchema = { type: 'number' };
      const result = validateSchema(42, schema);
      expect(result.valid).toBe(true);
    });

    it('validates boolean type', () => {
      const schema: OutputSchema = { type: 'boolean' };
      const result = validateSchema(true, schema);
      expect(result.valid).toBe(true);
    });

    it('rejects wrong primitive types', () => {
      const schema: OutputSchema = { type: 'number' };
      const result = validateSchema('not a number', schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root: expected number, got string');
    });
  });

  // ─── Required Fields ────────────────────────────────────────────

  describe('required fields', () => {
    it('passes when all required fields are present', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
      };
      const result = validateSchema({ id: '123', name: 'test' }, schema);
      expect(result.valid).toBe(true);
    });

    it('fails when required field is missing', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
      };
      const result = validateSchema({ id: '123' }, schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root: missing required field "name"');
    });

    it('fails when multiple required fields are missing', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['id', 'name', 'email'],
      };
      const result = validateSchema({}, schema);
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThanOrEqual(3);
    });
  });

  // ─── Properties Validation ──────────────────────────────────────

  describe('properties validation', () => {
    it('validates nested property types', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          status: { type: 'string' },
          count: { type: 'number' },
        },
      };
      const result = validateSchema({ status: 'ok', count: 42 }, schema);
      expect(result.valid).toBe(true);
    });

    it('detects type mismatch in nested property', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          count: { type: 'number' },
        },
      };
      const result = validateSchema({ count: 'not a number' }, schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root.count: expected number, got string');
    });

    it('allows extra properties not in schema', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
      };
      const result = validateSchema({ id: '123', extraField: 'value' }, schema);
      expect(result.valid).toBe(true);
    });

    it('validates deeply nested objects', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          user: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              age: { type: 'number' },
            },
          },
        },
      };
      const result = validateSchema({
        user: { name: 'Alice', age: 30 },
      }, schema);
      expect(result.valid).toBe(true);
    });

    it('detects errors in deeply nested objects', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          user: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
            },
          },
        },
      };
      const result = validateSchema({
        user: { email: 'alice@example.com' },
      }, schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root.user: missing required field "name"');
    });
  });

  // ─── Array Items Validation ─────────────────────────────────────

  describe('array items validation', () => {
    it('validates array of strings', () => {
      const schema: OutputSchema = {
        type: 'array',
        items: { type: 'string' },
      };
      const result = validateSchema(['foo', 'bar', 'baz'], schema);
      expect(result.valid).toBe(true);
    });

    it('detects type mismatch in array items', () => {
      const schema: OutputSchema = {
        type: 'array',
        items: { type: 'number' },
      };
      const result = validateSchema([1, 2, 'three'], schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root[2]: expected number, got string');
    });

    it('validates array of objects', () => {
      const schema: OutputSchema = {
        type: 'array',
        items: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
          },
        },
      };
      const result = validateSchema([
        { id: '1', name: 'Alice' },
        { id: '2', name: 'Bob' },
      ], schema);
      expect(result.valid).toBe(true);
    });

    it('detects missing required field in array item', () => {
      const schema: OutputSchema = {
        type: 'array',
        items: {
          type: 'object',
          required: ['id'],
        },
      };
      const result = validateSchema([
        { id: '1' },
        { name: 'missing id' },
      ], schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root[1]: missing required field "id"');
    });

    it('validates empty array', () => {
      const schema: OutputSchema = {
        type: 'array',
        items: { type: 'string' },
      };
      const result = validateSchema([], schema);
      expect(result.valid).toBe(true);
    });
  });

  // ─── Enum Validation ────────────────────────────────────────────

  describe('enum validation', () => {
    it('passes when value is in enum', () => {
      const schema: OutputSchema = {
        type: 'string',
        enum: ['success', 'error', 'pending'],
      };
      const result = validateSchema('success', schema);
      expect(result.valid).toBe(true);
    });

    it('fails when value is not in enum', () => {
      const schema: OutputSchema = {
        type: 'string',
        enum: ['success', 'error'],
      };
      const result = validateSchema('unknown', schema);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('root: value must be one of [success, error]');
    });

    it('validates enum with numbers', () => {
      const schema: OutputSchema = {
        type: 'number',
        enum: [1, 2, 3],
      };
      const result = validateSchema(2, schema);
      expect(result.valid).toBe(true);
    });

    it('validates enum in nested property', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['active', 'inactive'],
          },
        },
      };
      const result = validateSchema({ status: 'active' }, schema);
      expect(result.valid).toBe(true);
    });

    it('detects enum violation in nested property', () => {
      const schema: OutputSchema = {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['active', 'inactive'],
          },
        },
      };
      const result = validateSchema({ status: 'deleted' }, schema);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.includes('must be one of'))).toBe(true);
    });
  });

  // ─── Edge Cases ─────────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles null value', () => {
      const schema: OutputSchema = { type: 'object' };
      const result = validateSchema(null, schema);
      // Note: typeof null === 'object' in JavaScript, so null passes object type check
      // but fails required fields if any are specified
      expect(result.valid).toBe(true); // null is treated as empty object
    });

    it('validates empty object', () => {
      const schema: OutputSchema = { type: 'object' };
      const result = validateSchema({}, schema);
      expect(result.valid).toBe(true);
    });

    it('validates object with no properties defined', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['id'],
      };
      const result = validateSchema({ id: '123' }, schema);
      expect(result.valid).toBe(true);
    });

    it('validates complex nested structure', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['status', 'data'],
        properties: {
          status: {
            type: 'string',
            enum: ['success', 'error'],
          },
          data: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'name'],
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    active: { type: 'boolean' },
                  },
                },
              },
            },
          },
        },
      };

      const result = validateSchema({
        status: 'success',
        data: {
          items: [
            { id: '1', name: 'Item 1', active: true },
            { id: '2', name: 'Item 2', active: false },
          ],
        },
      }, schema);

      expect(result.valid).toBe(true);
    });

    it('reports all errors in complex nested structure', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['status', 'data'],
        properties: {
          status: {
            type: 'string',
            enum: ['success', 'error'],
          },
          data: {
            type: 'object',
            required: ['count'],
          },
        },
      };

      const result = validateSchema({
        status: 'invalid',
        data: {},
      }, schema);

      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThanOrEqual(2);
    });
  });

  // ─── Real-World Schemas ─────────────────────────────────────────

  describe('real-world schemas', () => {
    it('validates API response schema', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['status', 'data'],
        properties: {
          status: {
            type: 'string',
            enum: ['success', 'error'],
          },
          data: { type: 'object' },
          error: { type: 'string' },
        },
      };

      const result = validateSchema({
        status: 'success',
        data: { userId: '123', name: 'Alice' },
      }, schema);

      expect(result.valid).toBe(true);
    });

    it('validates incident report schema', () => {
      const schema: OutputSchema = {
        type: 'object',
        required: ['incident_id', 'severity', 'summary'],
        properties: {
          incident_id: { type: 'string' },
          severity: {
            type: 'string',
            enum: ['low', 'medium', 'high', 'critical'],
          },
          summary: { type: 'string' },
          details: { type: 'object' },
        },
      };

      const result = validateSchema({
        incident_id: 'INC-001',
        severity: 'high',
        summary: 'Database connection timeout',
        details: { db: 'prod-main', region: 'us-east-1' },
      }, schema);

      expect(result.valid).toBe(true);
    });
  });
});
