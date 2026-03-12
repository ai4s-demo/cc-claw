import { SessionEntry } from '@claw/shared';

/**
 * Async interface for session persistence backends.
 */
export interface SessionStore {
  get(key: string): Promise<SessionEntry | null>;
  set(key: string, entry: SessionEntry, ttlMs: number): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * In-memory session store using a Map. Mirrors the original SessionManager behavior.
 */
export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionEntry>();

  async get(key: string): Promise<SessionEntry | null> {
    return this.sessions.get(key) ?? null;
  }

  async set(key: string, entry: SessionEntry, _ttlMs: number): Promise<void> {
    this.sessions.set(key, entry);
  }

  async delete(key: string): Promise<void> {
    this.sessions.delete(key);
  }

  /** Remove all sessions that have exceeded TTL. Only meaningful for in-memory store. */
  cleanup(ttlMs: number): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.sessions) {
      if (now - entry.lastActiveAt > ttlMs) {
        this.sessions.delete(key);
        removed++;
      }
    }
    return removed;
  }
}
