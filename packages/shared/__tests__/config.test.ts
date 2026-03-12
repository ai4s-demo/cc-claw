import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { loadConfig, parseSimpleYaml } from '../src/config';

describe('parseSimpleYaml', () => {
  it('parses key: value pairs', () => {
    const result = parseSimpleYaml('name: test\nport: 3000');
    expect(result).toEqual({ name: 'test', port: '3000' });
  });

  it('strips double-quoted values', () => {
    const result = parseSimpleYaml('key: "hello world"');
    expect(result.key).toBe('hello world');
  });

  it('strips single-quoted values', () => {
    const result = parseSimpleYaml("key: 'hello world'");
    expect(result.key).toBe('hello world');
  });

  it('ignores comments and blank lines', () => {
    const result = parseSimpleYaml('# comment\n\nkey: value\n  # another');
    expect(result).toEqual({ key: 'value' });
  });

  it('ignores lines without colons', () => {
    const result = parseSimpleYaml('no-colon-here\nkey: value');
    expect(result).toEqual({ key: 'value' });
  });

  it('handles colons in values', () => {
    const result = parseSimpleYaml('url: http://example.com:8080');
    expect(result.url).toBe('http://example.com:8080');
  });
});

describe('loadConfig', () => {
  let stdoutSpy: jest.SpyInstance;
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'CLAW_MODE', 'PORT', 'LOG_LEVEL', 'AWS_REGION',
    'ANTHROPIC_MODEL', 'CLAUDE_CODE_USE_BEDROCK',
    'FEISHU_APP_ID', 'FEISHU_APP_SECRET',
    'FEISHU_VERIFICATION_TOKEN', 'FEISHU_ENCRYPT_KEY',
    'ADMIN_API_KEY',
  ];

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
    for (const key of envKeys) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  it('returns defaults when no env vars or yaml', () => {
    const config = loadConfig('/nonexistent/config.yaml');
    expect(config.mode).toBe('local');
    expect(config.port).toBe(3978);
    expect(config.logLevel).toBe('info');
    expect(config.aws.region).toBe('us-east-1');
    expect(config.claude.useBedrock).toBe(true);
  });

  it('env vars override defaults', () => {
    process.env.PORT = '8080';
    process.env.CLAW_MODE = 'aws';
    process.env.AWS_REGION = 'ap-northeast-1';
    const config = loadConfig('/nonexistent/config.yaml');
    expect(config.port).toBe(8080);
    expect(config.mode).toBe('aws');
    expect(config.aws.region).toBe('ap-northeast-1');
  });

  it('loads from config.yaml file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-test-'));
    const yamlPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(yamlPath, 'port: 9999\nclaw_mode: aws\n');
    const config = loadConfig(yamlPath);
    expect(config.port).toBe(9999);
    expect(config.mode).toBe('aws');
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('env vars take precedence over yaml', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-test-'));
    const yamlPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(yamlPath, 'port: 9999\n');
    process.env.PORT = '1111';
    const config = loadConfig(yamlPath);
    expect(config.port).toBe(1111);
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('logs configuration loaded message', () => {
    loadConfig('/nonexistent/config.yaml');
    expect(stdoutSpy).toHaveBeenCalled();
    const calls = stdoutSpy.mock.calls.map((c: unknown[]) => (c[0] as string));
    const configLog = calls.find((c: string) => c.includes('Configuration loaded'));
    expect(configLog).toBeDefined();
  });
});
