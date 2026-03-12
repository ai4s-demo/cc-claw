import { SessionManager } from '../src/session-manager';

describe('SessionManager', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns null for nonexistent session', () => {
    const mgr = new SessionManager(60000);
    expect(mgr.get('feishu', 'user1', 'agent1')).toBeNull();
  });

  it('stores and retrieves a session', () => {
    const mgr = new SessionManager(60000);
    mgr.set('feishu', 'user1', 'agent1', 'sess-123');
    expect(mgr.get('feishu', 'user1', 'agent1')).toBe('sess-123');
  });

  it('isolates sessions by platform/user/agent', () => {
    const mgr = new SessionManager(60000);
    mgr.set('feishu', 'user1', 'agent1', 'sess-a');
    mgr.set('feishu', 'user1', 'agent2', 'sess-b');
    mgr.set('feishu', 'user2', 'agent1', 'sess-c');
    mgr.set('slack', 'user1', 'agent1', 'sess-d');

    expect(mgr.get('feishu', 'user1', 'agent1')).toBe('sess-a');
    expect(mgr.get('feishu', 'user1', 'agent2')).toBe('sess-b');
    expect(mgr.get('feishu', 'user2', 'agent1')).toBe('sess-c');
    expect(mgr.get('slack', 'user1', 'agent1')).toBe('sess-d');
  });

  it('expires sessions after TTL', () => {
    const mgr = new SessionManager(100); // 100ms TTL
    mgr.set('feishu', 'user1', 'agent1', 'sess-123');

    // Mock Date.now to advance time
    const originalNow = Date.now;
    Date.now = () => originalNow() + 200;
    try {
      expect(mgr.get('feishu', 'user1', 'agent1')).toBeNull();
    } finally {
      Date.now = originalNow;
    }
  });

  it('touch refreshes session activity', () => {
    const mgr = new SessionManager(100);
    mgr.set('feishu', 'user1', 'agent1', 'sess-123');

    // Touch to refresh
    mgr.touch('feishu', 'user1', 'agent1');
    expect(mgr.get('feishu', 'user1', 'agent1')).toBe('sess-123');
  });

  it('expire removes a session manually', () => {
    const mgr = new SessionManager(60000);
    mgr.set('feishu', 'user1', 'agent1', 'sess-123');
    mgr.expire('feishu', 'user1', 'agent1');
    expect(mgr.get('feishu', 'user1', 'agent1')).toBeNull();
  });

  it('cleanup removes expired sessions', () => {
    const mgr = new SessionManager(100);
    mgr.set('feishu', 'user1', 'agent1', 'sess-1');
    mgr.set('feishu', 'user2', 'agent1', 'sess-2');

    const originalNow = Date.now;
    Date.now = () => originalNow() + 200;
    try {
      const removed = mgr.cleanup();
      expect(removed).toBe(2);
      expect(mgr.get('feishu', 'user1', 'agent1')).toBeNull();
    } finally {
      Date.now = originalNow;
    }
  });

  it('updates existing session on re-set', () => {
    const mgr = new SessionManager(60000);
    mgr.set('feishu', 'user1', 'agent1', 'sess-old');
    mgr.set('feishu', 'user1', 'agent1', 'sess-new');
    expect(mgr.get('feishu', 'user1', 'agent1')).toBe('sess-new');
  });

  it('logs session created and updated messages', () => {
    const mgr = new SessionManager(60000);
    mgr.set('feishu', 'user1', 'agent1', 'sess-1');
    mgr.set('feishu', 'user1', 'agent1', 'sess-2');

    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('Session created'))).toBe(true);
    expect(calls.some((c: string) => c.includes('Session updated'))).toBe(true);
  });
});
