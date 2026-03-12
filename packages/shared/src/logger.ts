type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function getConfiguredLevel(): LogLevel {
  const env = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
  if (env in LOG_LEVEL_PRIORITY) return env as LogLevel;
  return 'info';
}

/**
 * Structured JSON logger with component prefix.
 *
 * Usage:
 *   const log = new Logger('feishu');
 *   log.info('webhook received', { chatId: '123' });
 *
 * Output (single-line JSON):
 *   {"timestamp":"...","level":"info","component":"feishu","message":"webhook received","chatId":"123"}
 */
export class Logger {
  private readonly component: string;
  private readonly configuredLevel: LogLevel;

  constructor(component: string) {
    this.component = component;
    this.configuredLevel = getConfiguredLevel();
  }

  debug(message: string, data?: Record<string, unknown>): void {
    this.log('debug', message, data);
  }

  info(message: string, data?: Record<string, unknown>): void {
    this.log('info', message, data);
  }

  warn(message: string, data?: Record<string, unknown>): void {
    this.log('warn', message, data);
  }

  error(message: string, data?: Record<string, unknown>): void {
    this.log('error', message, data);
  }

  /**
   * Emit a CloudWatch Embedded Metric Format (EMF) log line.
   * Metrics are auto-extracted by CloudWatch without needing the SDK.
   */
  emf(
    namespace: string,
    dimensions: string[][],
    metrics: Array<{ Name: string; Unit: string }>,
    values: Record<string, number | string>,
  ): void {
    const emfLog = {
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{ Namespace: namespace, Dimensions: dimensions, Metrics: metrics }],
      },
      ...values,
    };
    process.stdout.write(JSON.stringify(emfLog) + '\n');
  }

  private log(level: LogLevel, message: string, data?: Record<string, unknown>): void {
    if (LOG_LEVEL_PRIORITY[level] < LOG_LEVEL_PRIORITY[this.configuredLevel]) return;

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      component: this.component,
      message,
      ...data,
    };

    const line = JSON.stringify(entry);
    if (level === 'error') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }
}
