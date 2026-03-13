import * as fs from 'fs';
import * as path from 'path';
import { Logger, AgentMemory, UserMemory } from '@claw/shared';

const log = new Logger('memory-store');

const MAX_FILE_SIZE_BYTES = 50 * 1024; // 50KB per file
const MAX_FAILURE_RECORDS = 50;
const MAX_USER_CONTEXT_ENTRIES = 20;
const MAX_RECENT_TOPICS = 10;

export class MemoryStore {
  private readonly memoryDir: string;
  private readonly usersDir: string;

  constructor(agentDir: string) {
    this.memoryDir = path.join(agentDir, '.memory');
    this.usersDir = path.join(this.memoryDir, 'users');
  }

  // ─── Agent Memory ─────────────────────────────────────────────

  getAgentMemory(): AgentMemory {
    const filePath = path.join(this.memoryDir, 'agent-memory.json');
    return this.readJsonFile<AgentMemory>(filePath, {
      version: 1,
      lastUpdated: new Date().toISOString(),
      failures: [],
      patterns: [],
    });
  }

  writeAgentMemory(memory: AgentMemory): void {
    memory.lastUpdated = new Date().toISOString();
    this.enforceAgentLimits(memory);
    const filePath = path.join(this.memoryDir, 'agent-memory.json');
    this.writeJsonFile(filePath, memory);
  }

  addFailure(pattern: string, lesson: string): void {
    const memory = this.getAgentMemory();

    const existing = memory.failures.find(f =>
      f.pattern.toLowerCase() === pattern.toLowerCase()
    );

    if (existing) {
      existing.occurrences++;
      existing.lastOccurredAt = new Date().toISOString();
      existing.lesson = lesson;
    } else {
      memory.failures.push({
        pattern,
        lesson,
        firstOccurredAt: new Date().toISOString(),
        lastOccurredAt: new Date().toISOString(),
        occurrences: 1,
      });
    }

    this.writeAgentMemory(memory);
    log.info('Failure recorded', { pattern, isNew: !existing });
  }

  /**
   * Record user feedback (positive or negative) to agent memory.
   * Positive feedback -> recorded as-is for pattern reinforcement.
   * Negative feedback -> also triggers addFailure() for operational learning.
   *
   * @param query - User's original query
   * @param response - Agent's response (truncated to 200 chars)
   * @param sentiment - 'positive' | 'negative'
   */
  addFeedback(query: string, response: string, sentiment: 'positive' | 'negative'): void {
    const memory = this.getAgentMemory();

    if (!memory.feedback) {
      memory.feedback = [];
    }

    // Truncate query and response to save space
    const truncatedQuery = query.substring(0, 200);
    const truncatedResponse = response.substring(0, 200);

    memory.feedback.push({
      timestamp: new Date().toISOString(),
      query: truncatedQuery,
      response: truncatedResponse,
      sentiment,
    });

    // Enforce FIFO limit of 30 entries
    if (memory.feedback.length > 30) {
      memory.feedback = memory.feedback.slice(-30);
    }

    // Negative feedback also triggers failure recording
    if (sentiment === 'negative') {
      this.addFailure(
        'User feedback: negative',
        `User provided negative feedback for query: "${truncatedQuery}". Response may have been incomplete, incorrect, or unclear. Consider improving responses for similar queries.`
      );
      // Reload memory after addFailure writes, to preserve the failure entry
      const updatedMemory = this.getAgentMemory();
      updatedMemory.feedback = memory.feedback; // Copy feedback array to updated memory
      this.writeAgentMemory(updatedMemory);
    } else {
      this.writeAgentMemory(memory);
    }

    log.info('Feedback recorded', { sentiment, queryPreview: truncatedQuery.substring(0, 50) });
  }

  // ─── User Memory ──────────────────────────────────────────────

  getUserMemory(userId: string): UserMemory {
    const filePath = this.userFilePath(userId);
    return this.readJsonFile<UserMemory>(filePath, {
      userId,
      displayName: '',
      lastActiveAt: new Date().toISOString(),
      preferences: {},
      context: [],
      recentTopics: [],
      stats: {
        totalQueries: 0,
        avgResponseTimeMs: 0,
        mostUsedSkills: [],
      },
    });
  }

  writeUserMemory(userId: string, memory: UserMemory): void {
    memory.lastActiveAt = new Date().toISOString();
    this.enforceUserLimits(memory);
    const filePath = this.userFilePath(userId);
    this.writeJsonFile(filePath, memory);
  }

  updateUserStats(
    userId: string,
    userName: string,
    durationMs: number,
    topic?: string,
  ): void {
    const memory = this.getUserMemory(userId);
    memory.displayName = userName || memory.displayName;
    memory.stats.totalQueries++;

    const n = memory.stats.totalQueries;
    memory.stats.avgResponseTimeMs = Math.round(
      ((n - 1) * memory.stats.avgResponseTimeMs + durationMs) / n
    );

    if (topic) {
      const existing = memory.recentTopics.find(t => t.topic === topic);
      if (existing) {
        existing.lastMentioned = new Date().toISOString();
      } else {
        memory.recentTopics.push({
          topic,
          lastMentioned: new Date().toISOString(),
        });
      }
    }

    this.writeUserMemory(userId, memory);
  }

  setUserContext(userId: string, key: string, value: string): void {
    const memory = this.getUserMemory(userId);
    const existing = memory.context.find(c => c.key === key);
    if (existing) {
      existing.value = value;
      existing.setAt = new Date().toISOString();
    } else {
      memory.context.push({ key, value, setAt: new Date().toISOString() });
    }
    this.writeUserMemory(userId, memory);
    log.info('User context set', { userId, key });
  }

  clearUserMemory(userId: string): void {
    const filePath = this.userFilePath(userId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      log.info('User memory cleared', { userId });
    }
  }

  // ─── Internal helpers ─────────────────────────────────────────

  private userFilePath(userId: string): string {
    const safe = userId.replace(/:/g, '__').replace(/[\/\\]/g, '_');
    return path.join(this.usersDir, `${safe}.json`);
  }

  private readJsonFile<T>(filePath: string, defaultValue: T): T {
    try {
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf-8');
        return JSON.parse(content) as T;
      }
    } catch (err) {
      log.warn('Failed to read memory file', { filePath, error: String(err) });
    }
    return defaultValue;
  }

  private writeJsonFile(filePath: string, data: unknown): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const content = JSON.stringify(data, null, 2);

    // Atomic write: write to temp file then rename
    const tmpPath = filePath + '.tmp';
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);

    log.debug('Memory file written', { filePath, sizeBytes: content.length });
  }

  private enforceAgentLimits(memory: AgentMemory): void {
    if (memory.failures.length > MAX_FAILURE_RECORDS) {
      memory.failures.sort((a, b) =>
        new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime()
      );
      memory.failures = memory.failures.slice(0, MAX_FAILURE_RECORDS);
    }
  }

  private enforceUserLimits(memory: UserMemory): void {
    if (memory.context.length > MAX_USER_CONTEXT_ENTRIES) {
      memory.context.sort((a, b) =>
        new Date(b.setAt).getTime() - new Date(a.setAt).getTime()
      );
      memory.context = memory.context.slice(0, MAX_USER_CONTEXT_ENTRIES);
    }

    if (memory.recentTopics.length > MAX_RECENT_TOPICS) {
      memory.recentTopics.sort((a, b) =>
        new Date(b.lastMentioned).getTime() - new Date(a.lastMentioned).getTime()
      );
      memory.recentTopics = memory.recentTopics.slice(0, MAX_RECENT_TOPICS);
    }

    const approxSize = JSON.stringify(memory).length;
    if (approxSize > MAX_FILE_SIZE_BYTES) {
      memory.context = memory.context.slice(0, Math.ceil(memory.context.length / 2));
      memory.recentTopics = memory.recentTopics.slice(0, Math.ceil(memory.recentTopics.length / 2));
      log.warn('User memory trimmed due to size limit', { userId: memory.userId, approxSize });
    }
  }
}
