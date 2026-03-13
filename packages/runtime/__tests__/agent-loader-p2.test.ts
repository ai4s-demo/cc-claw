import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { loadAgents } from '../src/agent-loader';

describe('Agent Loader P2 - Output Schema', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-agent-loader-'));
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    jest.restoreAllMocks();
  });

  function createAgentDir(agentName: string, configYaml: string, claudeMd = '# Test Agent'): string {
    const agentDir = path.join(tmpDir, agentName);
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'config.yaml'), configYaml);
    fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), claudeMd);
    return agentDir;
  }

  // ─── Inline Schema Parsing ──────────────────────────────────────
  // Note: Inline schema parsing requires a full YAML parser.
  // For production use, recommend file-based schemas which work reliably.

  describe('inline output_schema parsing (requires YAML library)', () => {
    it('loads inline object schema', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
  required:
    - status
    - data
  properties:
    status:
      type: string
      enum:
        - success
        - error
    data:
      type: object
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent).toBeDefined();
      expect(agent?.outputSchema).toBeDefined();
      expect(agent?.outputSchema?.schema.type).toBe('object');
      expect(agent?.outputSchema?.schema.required).toEqual(['status', 'data']);
      expect(agent?.outputSchema?.schema.properties?.status.type).toBe('string');
      expect(agent?.outputSchema?.schema.properties?.status.enum).toEqual(['success', 'error']);
    });

    it('loads inline array schema', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: array
  items:
    type: object
    required:
      - id
    properties:
      id:
        type: string
      name:
        type: string
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema).toBeDefined();
      expect(agent?.outputSchema?.schema.type).toBe('array');
      expect(agent?.outputSchema?.schema.items?.type).toBe('object');
      expect(agent?.outputSchema?.schema.items?.required).toEqual(['id']);
    });

    it('loads simple string schema', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: string
  enum:
    - approved
    - rejected
    - pending
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema?.schema.type).toBe('string');
      expect(agent?.outputSchema?.schema.enum).toEqual(['approved', 'rejected', 'pending']);
    });

    it('sets default onViolation to warn when not specified', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema?.onViolation).toBe('warn');
    });

    it('loads onViolation setting from config', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
output_schema_on_violation: block
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema?.onViolation).toBe('block');
    });
  });

  // ─── File Reference Schema ──────────────────────────────────────

  describe('file reference output_schema parsing', () => {
    it('loads schema from file reference', () => {
      const agentDir = createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ./schemas/output.json
output_schema_on_violation: warn
`);

      const schemasDir = path.join(agentDir, 'schemas');
      fs.mkdirSync(schemasDir);
      fs.writeFileSync(
        path.join(schemasDir, 'output.json'),
        JSON.stringify({
          type: 'object',
          required: ['incident_id', 'severity'],
          properties: {
            incident_id: { type: 'string' },
            severity: {
              type: 'string',
              enum: ['low', 'medium', 'high', 'critical'],
            },
          },
        })
      );

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema).toBeDefined();
      expect(agent?.outputSchema?.schema.type).toBe('object');
      expect(agent?.outputSchema?.schema.required).toEqual(['incident_id', 'severity']);
      expect(agent?.outputSchema?.schema.properties?.severity.enum).toEqual([
        'low',
        'medium',
        'high',
        'critical',
      ]);
    });

    it('throws error when schema file not found', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ./schemas/nonexistent.json
`);

      expect(() => loadAgents(tmpDir)).toThrow('Output schema file not found');
    });

    it('prevents path traversal attacks', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ../../../etc/passwd
`);

      expect(() => loadAgents(tmpDir)).toThrow('Schema file must be within agent directory');
    });

    it('allows nested schema file within agent directory', () => {
      const agentDir = createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ./schemas/nested/output.json
`);

      const nestedDir = path.join(agentDir, 'schemas', 'nested');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(
        path.join(nestedDir, 'output.json'),
        JSON.stringify({ type: 'string' })
      );

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema?.schema.type).toBe('string');
    });
  });

  // ─── Edge Cases ─────────────────────────────────────────────────

  describe('output_schema edge cases', () => {
    it('handles agent with no output_schema', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
allowed_tools: Read,Grep
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent).toBeDefined();
      expect(agent?.outputSchema).toBeUndefined();
    });

    it('throws error when schema is missing type field (requires YAML library)', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  required:
    - status
`);

      expect(() => loadAgents(tmpDir)).toThrow('Output schema must have a "type" field');
    });

    it('loads complex nested schema (requires YAML library)', () => {
      const config = `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
  required:
    - status
    - data
  properties:
    status:
      type: string
      enum:
        - success
        - error
    data:
      type: object
      properties:
        items:
          type: array
          items:
            type: object
            required:
              - id
              - name
            properties:
              id:
                type: string
              name:
                type: string
              active:
                type: boolean
`;
      createAgentDir('test-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema).toBeDefined();
      expect(agent?.outputSchema?.schema.type).toBe('object');
      expect(agent?.outputSchema?.schema.properties?.data.properties?.items.type).toBe('array');
      expect(agent?.outputSchema?.schema.properties?.data.properties?.items.items?.type).toBe('object');
      expect(agent?.outputSchema?.schema.properties?.data.properties?.items.items?.required).toEqual([
        'id',
        'name',
      ]);
    });

    it('handles invalid JSON in schema file', () => {
      const agentDir = createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ./schemas/invalid.json
`);

      const schemasDir = path.join(agentDir, 'schemas');
      fs.mkdirSync(schemasDir);
      fs.writeFileSync(path.join(schemasDir, 'invalid.json'), 'not valid json');

      expect(() => loadAgents(tmpDir)).toThrow();
    });
  });

  // ─── Integration with Other Config ──────────────────────────────

  describe('output_schema integration', () => {
    it('loads agent with both guardrails and output_schema (requires YAML library)', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
guardrails:
  output_must_not_contain:
    - pattern: "password"
      message: "No passwords allowed"
  on_violation: warn
output_schema:
  type: object
  required:
    - status
output_schema_on_violation: block
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.guardrails).toBeDefined();
      expect(agent?.guardrails?.outputMustNotContain).toHaveLength(1);
      expect(agent?.outputSchema).toBeDefined();
      expect(agent?.outputSchema?.schema.type).toBe('object');
      expect(agent?.outputSchema?.onViolation).toBe('block');
    });

    it('loads agent with memory and output_schema (requires YAML library)', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
memory:
  enabled: true
  user_context_max_chars: 500
output_schema:
  type: object
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.memory?.enabled).toBe(true);
      expect(agent?.outputSchema).toBeDefined();
    });

    it('loads all config sections together (requires YAML library)', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
allowed_tools: Read,Grep,Bash
timeout_ms: 120000
guardrails:
  max_response_length: 5000
  on_violation: warn
memory:
  enabled: true
output_schema:
  type: object
  required:
    - result
output_schema_on_violation: warn
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.name).toBe('test-agent');
      expect(agent?.timeoutMs).toBe(120000);
      expect(agent?.guardrails?.maxResponseLength).toBe(5000);
      expect(agent?.memory?.enabled).toBe(true);
      expect(agent?.outputSchema?.schema.required).toEqual(['result']);
      expect(agent?.outputSchema?.onViolation).toBe('warn');
    });
  });

  // ─── Invalid Config Values ──────────────────────────────────────

  describe('invalid config values', () => {
    it('handles empty output_schema object', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      // Empty schema should be treated as undefined
      expect(agent?.outputSchema).toBeUndefined();
    });

    it('handles output_schema with null value', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: null
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema).toBeUndefined();
    });

    it('validates output_schema_on_violation values (requires YAML library)', () => {
      createAgentDir('test-agent', `
name: test-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
output_schema_on_violation: warn
`);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('test-agent');

      expect(agent?.outputSchema?.onViolation).toBe('warn');
    });
  });

  // ─── Real-World Schema Examples ─────────────────────────────────

  describe('real-world schema examples', () => {
    it('loads API response schema (requires YAML library)', () => {
      const config = `
name: api-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: object
  required:
    - status
    - data
  properties:
    status:
      type: string
      enum:
        - success
        - error
    data:
      type: object
    error:
      type: string
output_schema_on_violation: block
`;
      createAgentDir('api-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('api-agent');

      expect(agent?.outputSchema?.schema.required).toEqual(['status', 'data']);
      expect(agent?.outputSchema?.onViolation).toBe('block');
    });

    it('loads incident report schema', () => {
      const agentDir = createAgentDir('incident-agent', `
name: incident-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema: ./schemas/incident.json
`);

      const schemasDir = path.join(agentDir, 'schemas');
      fs.mkdirSync(schemasDir);
      fs.writeFileSync(
        path.join(schemasDir, 'incident.json'),
        JSON.stringify({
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
        })
      );

      const agents = loadAgents(tmpDir);
      const agent = agents.get('incident-agent');

      expect(agent?.outputSchema?.schema.required).toEqual([
        'incident_id',
        'severity',
        'summary',
      ]);
    });

    it('loads list response schema (requires YAML library)', () => {
      const config = `
name: list-agent
model: us.anthropic.claude-sonnet-4-6-v1
output_schema:
  type: array
  items:
    type: object
    required:
      - id
      - name
      - status
    properties:
      id:
        type: string
      name:
        type: string
      status:
        type: string
        enum:
          - active
          - inactive
          - pending
`;
      createAgentDir('list-agent', config);

      const agents = loadAgents(tmpDir);
      const agent = agents.get('list-agent');

      expect(agent?.outputSchema?.schema.type).toBe('array');
      expect(agent?.outputSchema?.schema.items?.required).toEqual(['id', 'name', 'status']);
    });
  });
});
