import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { buildClaudeMd } from '../src/claudemd-builder';

const FIXTURES = path.join(__dirname, 'fixtures', 'valid-agent');

describe('buildClaudeMd', () => {
  let tmpDir: string;
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-claudemd-'));
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    jest.restoreAllMocks();
  });

  it('assembles CLAUDE.md from template', () => {
    buildClaudeMd(FIXTURES, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('# Test Agent');
    expect(content).toContain('You are a test agent.');
  });

  it('includes knowledge section when knowledge dir has .md files', () => {
    buildClaudeMd(FIXTURES, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('## Knowledge Base');
    expect(content).toContain('knowledge/guide.md');
  });

  it('includes skills section when skills dir has .md files', () => {
    buildClaudeMd(FIXTURES, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('## Available Skills');
    expect(content).toContain('deploy');
  });

  it('copies skill files to workDir', () => {
    buildClaudeMd(FIXTURES, tmpDir);
    const skillFile = path.join(tmpDir, 'skills', 'deploy.md');
    expect(fs.existsSync(skillFile)).toBe(true);
    expect(fs.readFileSync(skillFile, 'utf-8')).toContain('Deploy Skill');
  });

  it('creates workDir if it does not exist', () => {
    const nestedDir = path.join(tmpDir, 'nested', 'work');
    buildClaudeMd(FIXTURES, nestedDir);
    expect(fs.existsSync(path.join(nestedDir, 'CLAUDE.md'))).toBe(true);
  });

  it('handles agent with no knowledge or skills', () => {
    const bareAgent = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-bare-'));
    fs.writeFileSync(path.join(bareAgent, 'CLAUDE.md'), '# Bare Agent');
    buildClaudeMd(bareAgent, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('# Bare Agent');
    expect(content).not.toContain('## Knowledge Base');
    expect(content).not.toContain('## Available Skills');
    fs.rmSync(bareAgent, { recursive: true });
  });

  it('logs CLAUDE.md assembled message', () => {
    buildClaudeMd(FIXTURES, tmpDir);
    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    expect(calls.some((c: string) => c.includes('CLAUDE.md assembled'))).toBe(true);
  });
});
