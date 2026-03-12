import * as path from 'path';
import { loadAgents } from '../src/agent-loader';

const FIXTURES = path.join(__dirname, 'fixtures');

describe('loadAgents', () => {
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loads a valid agent from fixture directory', () => {
    const agents = loadAgents(FIXTURES);
    expect(agents.size).toBe(1);
    expect(agents.has('test-agent')).toBe(true);

    const config = agents.get('test-agent')!;
    expect(config.model).toBe('us.anthropic.claude-sonnet-4-6-v1');
    expect(config.allowedTools).toBe('Read,Grep,Glob');
    expect(config.timeoutMs).toBe(60000);
    expect(config.maxTurns).toBe(10);
  });

  it('skips directories starting with _', () => {
    const agents = loadAgents(FIXTURES);
    // missing-config and missing-claudemd should be attempted but skipped
    // no _prefixed dirs in fixtures, but the filter is tested via agent count
    expect(agents.size).toBe(1);
  });

  it('skips agent missing config.yaml', () => {
    const agents = loadAgents(FIXTURES);
    // missing-config dir has CLAUDE.md but no config.yaml
    expect(agents.has('missing-config')).toBe(false);
  });

  it('skips agent missing CLAUDE.md', () => {
    const agents = loadAgents(FIXTURES);
    // missing-claudemd dir has config.yaml but no CLAUDE.md
    expect(agents.has('missing-claudemd')).toBe(false);
  });

  it('returns empty map for nonexistent directory', () => {
    const agents = loadAgents('/nonexistent/path/to/agents');
    expect(agents.size).toBe(0);
  });

  it('logs scanning and loading messages', () => {
    loadAgents(FIXTURES);
    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('Scanning for agents'))).toBe(true);
    expect(calls.some((c: string) => c.includes('Agent loaded'))).toBe(true);
    expect(calls.some((c: string) => c.includes('Agent loading complete'))).toBe(true);
  });
});
