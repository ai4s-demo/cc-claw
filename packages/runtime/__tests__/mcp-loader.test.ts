import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { loadMcpConfig } from '../src/mcp-loader';

describe('loadMcpConfig', () => {
  let agentDir: string;
  let workDir: string;

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-mcp-agent-'));
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-mcp-work-'));
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true });
    fs.rmSync(workDir, { recursive: true });
    jest.restoreAllMocks();
  });

  it('returns null when no mcp.json exists', () => {
    expect(loadMcpConfig(agentDir, workDir)).toBeNull();
  });

  it('copies mcp.json to workDir/config/', () => {
    fs.writeFileSync(path.join(agentDir, 'mcp.json'), '{"servers": {}}');
    const outPath = loadMcpConfig(agentDir, workDir);
    expect(outPath).toBe(path.join(workDir, 'config', 'mcp.json'));
    expect(fs.existsSync(outPath!)).toBe(true);
  });

  it('resolves ${ENV_VAR} placeholders', () => {
    process.env.TEST_MCP_TOKEN = 'secret-token';
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      '{"token": "${TEST_MCP_TOKEN}"}',
    );
    const outPath = loadMcpConfig(agentDir, workDir)!;
    const content = fs.readFileSync(outPath, 'utf-8');
    expect(content).toContain('secret-token');
    expect(content).not.toContain('${TEST_MCP_TOKEN}');
    delete process.env.TEST_MCP_TOKEN;
  });

  it('replaces unresolved env vars with empty string', () => {
    delete process.env.NONEXISTENT_VAR;
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      '{"key": "${NONEXISTENT_VAR}"}',
    );
    const outPath = loadMcpConfig(agentDir, workDir)!;
    const content = fs.readFileSync(outPath, 'utf-8');
    expect(content).toBe('{"key": ""}');
  });
});
