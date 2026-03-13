import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { buildClaudeMd } from '../src/claudemd-builder';
import { MemoryStore } from '../src/memory-store';
import type { AgentMemory } from '@claw/shared';

describe('feedback loop integration', () => {
  let tmpDir: string;
  let agentDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-feedback-'));
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-fb-agent-'));
    fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Test Agent');
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    fs.rmSync(agentDir, { recursive: true });
    jest.restoreAllMocks();
  });

  describe('failure detection and recording', () => {
    it('MemoryStore.addFailure records a new failure', () => {
      const store = new MemoryStore(agentDir);
      store.addFailure('Timeout on cost-query', 'Break into smaller steps');
      const memory = store.getAgentMemory();
      expect(memory.failures).toHaveLength(1);
      expect(memory.failures[0].pattern).toBe('Timeout on cost-query');
      expect(memory.failures[0].lesson).toBe('Break into smaller steps');
      expect(memory.failures[0].occurrences).toBe(1);
    });

    it('deduplicates similar failures by incrementing occurrences', () => {
      const store = new MemoryStore(agentDir);
      store.addFailure('Timeout on cost-query', 'Lesson v1');
      store.addFailure('timeout on cost-query', 'Lesson v2');
      store.addFailure('TIMEOUT ON COST-QUERY', 'Lesson v3');

      const memory = store.getAgentMemory();
      expect(memory.failures).toHaveLength(1);
      expect(memory.failures[0].occurrences).toBe(3);
      expect(memory.failures[0].lesson).toBe('Lesson v3');
    });

    it('stores different failure patterns separately', () => {
      const store = new MemoryStore(agentDir);
      store.addFailure('Timeout', 'Timeout lesson');
      store.addFailure('Circuit breaker', 'CB lesson');
      store.addFailure('Guardrail violation', 'GR lesson');

      const memory = store.getAgentMemory();
      expect(memory.failures).toHaveLength(3);
    });
  });

  describe('injection into CLAUDE.md', () => {
    it('injects Known Issues section when agent memory has failures', () => {
      // Set up agent memory with failures
      const memDir = path.join(agentDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      const memory: AgentMemory = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        failures: [
          {
            pattern: 'Timeout',
            lesson: 'Break complex queries into smaller steps',
            firstOccurredAt: '2026-01-01T00:00:00Z',
            lastOccurredAt: '2026-01-01T00:00:00Z',
            occurrences: 3,
          },
        ],
        patterns: [],
      };
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), JSON.stringify(memory));

      buildClaudeMd(agentDir, tmpDir);
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      expect(content).toContain('## Known Issues');
      expect(content).toContain('Break complex queries into smaller steps');
    });

    it('does not inject Known Issues when there are no failures', () => {
      const memDir = path.join(agentDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      const memory: AgentMemory = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        failures: [],
        patterns: [],
      };
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), JSON.stringify(memory));

      buildClaudeMd(agentDir, tmpDir);
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      expect(content).not.toContain('Known Issues');
    });

    it('limits injected lessons to max 10', () => {
      const memDir = path.join(agentDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      const memory: AgentMemory = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        failures: Array.from({ length: 20 }, (_, i) => ({
          pattern: `pattern-${i}`,
          lesson: `lesson-${i}`,
          firstOccurredAt: '2026-01-01T00:00:00Z',
          lastOccurredAt: '2026-01-01T00:00:00Z',
          occurrences: 1,
        })),
        patterns: [],
      };
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), JSON.stringify(memory));

      buildClaudeMd(agentDir, tmpDir);
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      const lessonLines = content.split('\n').filter(line => line.startsWith('- lesson-'));
      expect(lessonLines.length).toBeLessThanOrEqual(10);
    });

    it('sorts lessons by occurrences (most frequent first)', () => {
      const memDir = path.join(agentDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      const memory: AgentMemory = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        failures: [
          {
            pattern: 'rare',
            lesson: 'Rare lesson',
            firstOccurredAt: '2026-01-01T00:00:00Z',
            lastOccurredAt: '2026-01-01T00:00:00Z',
            occurrences: 1,
          },
          {
            pattern: 'frequent',
            lesson: 'Frequent lesson',
            firstOccurredAt: '2026-01-01T00:00:00Z',
            lastOccurredAt: '2026-01-01T00:00:00Z',
            occurrences: 10,
          },
        ],
        patterns: [],
      };
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), JSON.stringify(memory));

      buildClaudeMd(agentDir, tmpDir);
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      const frequentIdx = content.indexOf('Frequent lesson');
      const rareIdx = content.indexOf('Rare lesson');
      expect(frequentIdx).toBeLessThan(rareIdx);
    });

    it('respects agentNotesMaxChars budget', () => {
      const memDir = path.join(agentDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      const memory: AgentMemory = {
        version: 1,
        lastUpdated: new Date().toISOString(),
        failures: Array.from({ length: 5 }, (_, i) => ({
          pattern: `pattern-${i}`,
          lesson: 'A'.repeat(200),
          firstOccurredAt: '2026-01-01T00:00:00Z',
          lastOccurredAt: '2026-01-01T00:00:00Z',
          occurrences: 1,
        })),
        patterns: [],
      };
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), JSON.stringify(memory));

      // Use a very small budget
      buildClaudeMd(agentDir, tmpDir, { agentNotesMaxChars: 300 });
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      const knownIssues = content.substring(content.indexOf('## Known Issues'));
      // With 300 char budget, not all 5 lessons should be included
      const lessonLines = knownIssues.split('\n').filter(line => line.startsWith('- '));
      expect(lessonLines.length).toBeLessThan(5);
    });

    it('handles missing .memory directory gracefully', () => {
      buildClaudeMd(agentDir, tmpDir);
      const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      expect(content).toContain('# Test Agent');
      expect(content).not.toContain('Known Issues');
    });
  });
});
