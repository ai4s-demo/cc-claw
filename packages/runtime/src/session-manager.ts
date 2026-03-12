import { Logger, SessionEntry } from '@claw/shared';
import { SessionStore, InMemorySessionStore } from './session-store';

const log = new Logger('session');

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export class SessionManager {
  private readonly store: SessionStore;
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_TTL_MS, store?: SessionStore) {
    this.ttlMs = ttlMs;
    this.store = store ?? new InMemorySessionStore();
    log.info('Session manager initialized', { ttlMs: this.ttlMs, storeType: store ? 'custom' : 'in-memory' });
  }

  private buildKey(platform: string, userId: string, agentId: string): string {
    return `${platform}:${userId}:${agentId}`;
  }

  async get(platform: string, userId: string, agentId: string): Promise<string | null> {
    const key = this.buildKey(platform, userId, agentId);
    const entry = await this.store.get(key);
    if (!entry) {
      log.debug('No session found', { key });
      return null;
    }
    if (Date.now() - entry.lastActiveAt > this.ttlMs) {
      await this.store.delete(key);
      log.info('Session expired', { key, sessionId: entry.sessionId, idleMs: Date.now() - entry.lastActiveAt });
      return null;
    }
    log.debug('Session found', { key, sessionId: entry.sessionId });
    return entry.sessionId;
  }

  async set(platform: string, userId: string, agentId: string, sessionId: string): Promise<void> {
    const key = this.buildKey(platform, userId, agentId);
    await this.store.set(key, { sessionId, lastActiveAt: Date.now() }, this.ttlMs);
    log.info('Session set', { key, sessionId });
  }

  async touch(platform: string, userId: string, agentId: string): Promise<void> {
    const key = this.buildKey(platform, userId, agentId);
    const entry = await this.store.get(key);
    if (entry) {
      entry.lastActiveAt = Date.now();
      await this.store.set(key, entry, this.ttlMs);
      log.debug('Session touched', { key });
    }
  }

  async expire(platform: string, userId: string, agentId: string): Promise<void> {
    const key = this.buildKey(platform, userId, agentId);
    await this.store.delete(key);
    log.info('Session manually expired', { key });
  }

  /** Remove all sessions that have exceeded TTL (only works with InMemorySessionStore) */
  cleanup(): number {
    if (this.store instanceof InMemorySessionStore) {
      const removed = this.store.cleanup(this.ttlMs);
      if (removed > 0) {
        log.info('Session cleanup complete', { removed });
      }
      return removed;
    }
    // Redis handles expiry via TTL natively
    return 0;
  }
}
