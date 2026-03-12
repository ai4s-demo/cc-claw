import { Logger, SessionEntry } from '@claw/shared';

const log = new Logger('session');

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export class SessionManager {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
    log.info('Session manager initialized', { ttlMs: this.ttlMs });
  }

  private buildKey(platform: string, userId: string, agentId: string): string {
    return `${platform}:${userId}:${agentId}`;
  }

  get(platform: string, userId: string, agentId: string): string | null {
    const key = this.buildKey(platform, userId, agentId);
    const entry = this.sessions.get(key);
    if (!entry) {
      log.debug('No session found', { key });
      return null;
    }
    if (Date.now() - entry.lastActiveAt > this.ttlMs) {
      this.sessions.delete(key);
      log.info('Session expired', { key, sessionId: entry.sessionId, idleMs: Date.now() - entry.lastActiveAt });
      return null;
    }
    log.debug('Session found', { key, sessionId: entry.sessionId });
    return entry.sessionId;
  }

  set(platform: string, userId: string, agentId: string, sessionId: string): void {
    const key = this.buildKey(platform, userId, agentId);
    const isNew = !this.sessions.has(key);
    this.sessions.set(key, { sessionId, lastActiveAt: Date.now() });
    log.info(isNew ? 'Session created' : 'Session updated', { key, sessionId });
  }

  touch(platform: string, userId: string, agentId: string): void {
    const key = this.buildKey(platform, userId, agentId);
    const entry = this.sessions.get(key);
    if (entry) {
      entry.lastActiveAt = Date.now();
      log.debug('Session touched', { key });
    }
  }

  expire(platform: string, userId: string, agentId: string): void {
    const key = this.buildKey(platform, userId, agentId);
    const deleted = this.sessions.delete(key);
    if (deleted) {
      log.info('Session manually expired', { key });
    }
  }

  /** Remove all sessions that have exceeded TTL */
  cleanup(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.sessions) {
      if (now - entry.lastActiveAt > this.ttlMs) {
        this.sessions.delete(key);
        removed++;
        log.debug('Session cleaned up', { key, sessionId: entry.sessionId });
      }
    }
    if (removed > 0) {
      log.info('Session cleanup complete', { removed, remaining: this.sessions.size });
    }
    return removed;
  }
}
