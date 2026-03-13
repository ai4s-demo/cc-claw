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

  it('returns null for nonexistent session', async () => {
    const mgr = new SessionManager(60000);
    expect(await mgr.get('feishu', 'user1', 'agent1')).toBeNull();
  });

  it('stores and retrieves a session', async () => {
    const mgr = new SessionManager(60000);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-123');
    expect(await mgr.get('feishu', 'user1', 'agent1')).toBe('sess-123');
  });

  it('isolates sessions by platform/user/agent', async () => {
    const mgr = new SessionManager(60000);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-a');
    await mgr.set('feishu', 'user1', 'agent2', 'sess-b');
    await mgr.set('feishu', 'user2', 'agent1', 'sess-c');
    await mgr.set('slack', 'user1', 'agent1', 'sess-d');

    expect(await mgr.get('feishu', 'user1', 'agent1')).toBe('sess-a');
    expect(await mgr.get('feishu', 'user1', 'agent2')).toBe('sess-b');
    expect(await mgr.get('feishu', 'user2', 'agent1')).toBe('sess-c');
    expect(await mgr.get('slack', 'user1', 'agent1')).toBe('sess-d');
  });

  it('expires sessions after TTL', async () => {
    const mgr = new SessionManager(100); // 100ms TTL
    await mgr.set('feishu', 'user1', 'agent1', 'sess-123');

    // Mock Date.now to advance time
    const originalNow = Date.now;
    Date.now = () => originalNow() + 200;
    try {
      expect(await mgr.get('feishu', 'user1', 'agent1')).toBeNull();
    } finally {
      Date.now = originalNow;
    }
  });

  it('touch refreshes session activity', async () => {
    const mgr = new SessionManager(100);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-123');

    // Touch to refresh
    await mgr.touch('feishu', 'user1', 'agent1');
    expect(await mgr.get('feishu', 'user1', 'agent1')).toBe('sess-123');
  });

  it('expire removes a session manually', async () => {
    const mgr = new SessionManager(60000);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-123');
    await mgr.expire('feishu', 'user1', 'agent1');
    expect(await mgr.get('feishu', 'user1', 'agent1')).toBeNull();
  });

  it('cleanup removes expired sessions', async () => {
    const mgr = new SessionManager(100);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-1');
    await mgr.set('feishu', 'user2', 'agent1', 'sess-2');

    const originalNow = Date.now;
    Date.now = () => originalNow() + 200;
    try {
      const removed = mgr.cleanup();
      expect(removed).toBe(2);
      expect(await mgr.get('feishu', 'user1', 'agent1')).toBeNull();
    } finally {
      Date.now = originalNow;
    }
  });

  it('updates existing session on re-set', async () => {
    const mgr = new SessionManager(60000);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-old');
    await mgr.set('feishu', 'user1', 'agent1', 'sess-new');
    expect(await mgr.get('feishu', 'user1', 'agent1')).toBe('sess-new');
  });

  it('logs session set messages', async () => {
    const mgr = new SessionManager(60000);
    await mgr.set('feishu', 'user1', 'agent1', 'sess-1');
    await mgr.set('feishu', 'user1', 'agent1', 'sess-2');

    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.filter((c: string) => c.includes('Session set')).length).toBe(2);
  });
});
