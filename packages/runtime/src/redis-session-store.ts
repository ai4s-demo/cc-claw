import Redis from 'ioredis';
import { Logger, SessionEntry } from '@claw/shared';
import { SessionStore } from './session-store';

const log = new Logger('redis-session-store');

export interface RedisSessionStoreOptions {
  /** Redis connection URL (e.g. redis://host:port) */
  url?: string;
  host?: string;
  port?: number;
  password?: string;
  db?: number;
  keyPrefix?: string;
}

const DEFAULT_KEY_PREFIX = 'claw:session:';

export class RedisSessionStore implements SessionStore {
  private readonly redis: Redis;
  private readonly keyPrefix: string;

  constructor(opts: RedisSessionStoreOptions = {}) {
    this.keyPrefix = opts.keyPrefix ?? DEFAULT_KEY_PREFIX;

    if (opts.url) {
      this.redis = new Redis(opts.url);
    } else {
      this.redis = new Redis({
        host: opts.host ?? '127.0.0.1',
        port: opts.port ?? 6379,
        password: opts.password,
        db: opts.db ?? 0,
      });
    }

    this.redis.on('error', (err) => {
      log.error('Redis connection error', { error: String(err) });
    });

    this.redis.on('connect', () => {
      log.info('Redis connected');
    });
  }

  private fullKey(key: string): string {
    return `${this.keyPrefix}${key}`;
  }

  async get(key: string): Promise<SessionEntry | null> {
    const raw = await this.redis.get(this.fullKey(key));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionEntry;
    } catch {
      log.warn('Failed to parse session entry from Redis', { key });
      return null;
    }
  }

  async set(key: string, entry: SessionEntry, ttlMs: number): Promise<void> {
    const fullKey = this.fullKey(key);
    const value = JSON.stringify(entry);
    await this.redis.set(fullKey, value, 'PX', ttlMs);
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(this.fullKey(key));
  }

  async disconnect(): Promise<void> {
    await this.redis.quit();
    log.info('Redis disconnected');
  }
}
