import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { MemoryStore } from '../src/memory-store';

describe('MemoryStore', () => {
  let tmpDir: string;
  let store: MemoryStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-memory-'));
    store = new MemoryStore(tmpDir);
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    jest.restoreAllMocks();
  });

  // ─── Agent Memory ───────────────────────────────────────────────

  describe('agent memory', () => {
    it('returns default agent memory when no file exists', () => {
      const memory = store.getAgentMemory();
      expect(memory.version).toBe(1);
      expect(memory.failures).toEqual([]);
      expect(memory.patterns).toEqual([]);
    });

    it('writes and reads agent memory', () => {
      const memory = store.getAgentMemory();
      memory.failures.push({
        pattern: 'timeout',
        lesson: 'Use shorter queries',
        firstOccurredAt: '2026-01-01T00:00:00Z',
        lastOccurredAt: '2026-01-01T00:00:00Z',
        occurrences: 1,
      });
      store.writeAgentMemory(memory);

      const loaded = store.getAgentMemory();
      expect(loaded.failures).toHaveLength(1);
      expect(loaded.failures[0].pattern).toBe('timeout');
      expect(loaded.failures[0].lesson).toBe('Use shorter queries');
    });

    it('addFailure creates a new failure record', () => {
      store.addFailure('timeout', 'Reduce query complexity');
      const memory = store.getAgentMemory();
      expect(memory.failures).toHaveLength(1);
      expect(memory.failures[0].occurrences).toBe(1);
    });

    it('addFailure deduplicates by pattern (case-insensitive)', () => {
      store.addFailure('Timeout', 'First lesson');
      store.addFailure('timeout', 'Updated lesson');
      const memory = store.getAgentMemory();
      expect(memory.failures).toHaveLength(1);
      expect(memory.failures[0].occurrences).toBe(2);
      expect(memory.failures[0].lesson).toBe('Updated lesson');
    });

    it('enforces max failure records limit', () => {
      for (let i = 0; i < 60; i++) {
        store.addFailure(`pattern-${i}`, `lesson-${i}`);
      }
      const memory = store.getAgentMemory();
      expect(memory.failures.length).toBeLessThanOrEqual(50);
    });
  });

  // ─── User Memory ────────────────────────────────────────────────

  describe('user memory', () => {
    it('returns default user memory when no file exists', () => {
      const memory = store.getUserMemory('user-1');
      expect(memory.userId).toBe('user-1');
      expect(memory.context).toEqual([]);
      expect(memory.stats.totalQueries).toBe(0);
    });

    it('writes and reads user memory', () => {
      const memory = store.getUserMemory('user-1');
      memory.displayName = 'Alice';
      store.writeUserMemory('user-1', memory);

      const loaded = store.getUserMemory('user-1');
      expect(loaded.displayName).toBe('Alice');
    });

    it('setUserContext stores key-value pairs', () => {
      store.setUserContext('user-1', 'team', 'platform');
      const memory = store.getUserMemory('user-1');
      expect(memory.context).toHaveLength(1);
      expect(memory.context[0].key).toBe('team');
      expect(memory.context[0].value).toBe('platform');
    });

    it('setUserContext updates existing keys', () => {
      store.setUserContext('user-1', 'team', 'platform');
      store.setUserContext('user-1', 'team', 'infrastructure');
      const memory = store.getUserMemory('user-1');
      expect(memory.context).toHaveLength(1);
      expect(memory.context[0].value).toBe('infrastructure');
    });

    it('updateUserStats increments query count and computes avg', () => {
      store.updateUserStats('user-1', 'Alice', 100);
      store.updateUserStats('user-1', 'Alice', 200);
      const memory = store.getUserMemory('user-1');
      expect(memory.stats.totalQueries).toBe(2);
      expect(memory.stats.avgResponseTimeMs).toBe(150);
      expect(memory.displayName).toBe('Alice');
    });

    it('updateUserStats tracks topics', () => {
      store.updateUserStats('user-1', 'Alice', 100, 'deployment');
      store.updateUserStats('user-1', 'Alice', 100, 'deployment');
      const memory = store.getUserMemory('user-1');
      expect(memory.recentTopics).toHaveLength(1);
      expect(memory.recentTopics[0].topic).toBe('deployment');
    });

    it('clearUserMemory removes user file', () => {
      store.setUserContext('user-1', 'key', 'value');
      store.clearUserMemory('user-1');
      const memory = store.getUserMemory('user-1');
      expect(memory.context).toEqual([]);
      expect(memory.stats.totalQueries).toBe(0);
    });

    it('enforces max context entries', () => {
      for (let i = 0; i < 25; i++) {
        store.setUserContext('user-1', `key-${i}`, `value-${i}`);
      }
      const memory = store.getUserMemory('user-1');
      expect(memory.context.length).toBeLessThanOrEqual(20);
    });

    it('enforces max recent topics', () => {
      for (let i = 0; i < 15; i++) {
        store.updateUserStats('user-1', 'Alice', 100, `topic-${i}`);
      }
      const memory = store.getUserMemory('user-1');
      expect(memory.recentTopics.length).toBeLessThanOrEqual(10);
    });
  });

  // ─── Edge Cases ─────────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles userId with special characters', () => {
      const userId = 'feishu:user/with\\special';
      store.setUserContext(userId, 'key', 'value');
      const memory = store.getUserMemory(userId);
      expect(memory.context).toHaveLength(1);
    });

    it('clearUserMemory is safe on non-existent user', () => {
      expect(() => store.clearUserMemory('nonexistent')).not.toThrow();
    });

    it('handles corrupted JSON gracefully', () => {
      const memDir = path.join(tmpDir, '.memory');
      fs.mkdirSync(memDir, { recursive: true });
      fs.writeFileSync(path.join(memDir, 'agent-memory.json'), 'not valid json');
      const memory = store.getAgentMemory();
      expect(memory.failures).toEqual([]);
    });
  });
});
