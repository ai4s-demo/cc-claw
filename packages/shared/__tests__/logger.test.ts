import { Logger } from '../src/logger';

describe('Logger', () => {
  let stdoutSpy: jest.SpyInstance;
  let stderrSpy: jest.SpyInstance;
  const originalLogLevel = process.env.LOG_LEVEL;

  beforeEach(() => {
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    stderrSpy = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    if (originalLogLevel !== undefined) {
      process.env.LOG_LEVEL = originalLogLevel;
    } else {
      delete process.env.LOG_LEVEL;
    }
  });

  it('outputs structured JSON with component prefix', () => {
    process.env.LOG_LEVEL = 'debug';
    const log = new Logger('test-comp');
    log.info('hello world', { key: 'value' });

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const output = (stdoutSpy.mock.calls[0][0] as string).trim();
    const parsed = JSON.parse(output);

    expect(parsed.level).toBe('info');
    expect(parsed.component).toBe('test-comp');
    expect(parsed.message).toBe('hello world');
    expect(parsed.key).toBe('value');
    expect(parsed.timestamp).toBeDefined();
  });

  it('logs debug messages when LOG_LEVEL=debug', () => {
    process.env.LOG_LEVEL = 'debug';
    const log = new Logger('dbg');
    log.debug('debug message');

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse((stdoutSpy.mock.calls[0][0] as string).trim());
    expect(parsed.level).toBe('debug');
  });

  it('filters debug messages when LOG_LEVEL=info', () => {
    process.env.LOG_LEVEL = 'info';
    const log = new Logger('flt');
    log.debug('should be filtered');

    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it('filters info and debug when LOG_LEVEL=warn', () => {
    process.env.LOG_LEVEL = 'warn';
    const log = new Logger('flt');
    log.debug('filtered');
    log.info('filtered');
    log.warn('visible');

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse((stdoutSpy.mock.calls[0][0] as string).trim());
    expect(parsed.level).toBe('warn');
  });

  it('only shows error when LOG_LEVEL=error', () => {
    process.env.LOG_LEVEL = 'error';
    const log = new Logger('flt');
    log.debug('filtered');
    log.info('filtered');
    log.warn('filtered');
    log.error('visible');

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse((stderrSpy.mock.calls[0][0] as string).trim());
    expect(parsed.level).toBe('error');
  });

  it('writes error-level logs to stderr', () => {
    process.env.LOG_LEVEL = 'debug';
    const log = new Logger('err');
    log.error('something failed', { code: 500 });

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    expect(stdoutSpy).not.toHaveBeenCalled();
    const parsed = JSON.parse((stderrSpy.mock.calls[0][0] as string).trim());
    expect(parsed.level).toBe('error');
    expect(parsed.code).toBe(500);
  });

  it('defaults to info level for invalid LOG_LEVEL', () => {
    process.env.LOG_LEVEL = 'invalid';
    const log = new Logger('def');
    log.debug('filtered');
    log.info('visible');

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
  });

  it('defaults to info level when LOG_LEVEL is not set', () => {
    delete process.env.LOG_LEVEL;
    const log = new Logger('def');
    log.debug('filtered');
    log.info('visible');

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
  });

  describe('emf', () => {
    it('outputs EMF format with _aws metadata', () => {
      const log = new Logger('metrics');
      log.emf(
        'TestNamespace',
        [['Dim1']],
        [{ Name: 'Count', Unit: 'Count' }],
        { Dim1: 'val', Count: 1 },
      );

      expect(stdoutSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse((stdoutSpy.mock.calls[0][0] as string).trim());
      expect(parsed._aws).toBeDefined();
      expect(parsed._aws.CloudWatchMetrics[0].Namespace).toBe('TestNamespace');
      expect(parsed.Count).toBe(1);
      expect(parsed.Dim1).toBe('val');
    });
  });
});
