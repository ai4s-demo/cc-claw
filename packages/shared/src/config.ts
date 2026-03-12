import * as fs from 'fs';
import * as path from 'path';
import { Logger } from './logger';
import { SecretProvider, EnvSecretProvider } from './secret-provider';

const log = new Logger('config');

export type ClawMode = 'local' | 'aws';

export interface ClawConfig {
  mode: ClawMode;
  port: number;
  logLevel: string;

  aws: {
    region: string;
  };

  claude: {
    model: string;
    useBedrock: boolean;
  };

  feishu: {
    appId: string;
    appSecret: string;
    verificationToken: string;
    encryptKey: string;
  };

  slack: {
    botToken: string;
    signingSecret: string;
    allowedChannels: string;
  };

  teams: {
    appId: string;
    appPassword: string;
  };

  adminApiKey: string;
  jwtSecret: string;
}

/**
 * Load configuration from environment variables, with optional config.yaml overlay.
 * Env vars always take precedence over config.yaml values.
 */
export function loadConfig(configYamlPath?: string): ClawConfig {
  let yamlValues: Record<string, string> = {};

  if (configYamlPath) {
    yamlValues = loadSimpleYaml(configYamlPath);
  } else {
    const defaultPath = path.join(process.cwd(), 'config.yaml');
    if (fs.existsSync(defaultPath)) {
      yamlValues = loadSimpleYaml(defaultPath);
    }
  }

  const get = (envKey: string, yamlKey?: string, fallback = ''): string => {
    return process.env[envKey] ?? yamlValues[yamlKey ?? envKey.toLowerCase()] ?? fallback;
  };

  const config: ClawConfig = {
    mode: get('CLAW_MODE', 'claw_mode', 'local') as ClawMode,
    port: parseInt(get('PORT', 'port', '3978'), 10),
    logLevel: get('LOG_LEVEL', 'log_level', 'info'),

    aws: {
      region: get('AWS_REGION', 'aws_region', 'us-east-1'),
    },

    claude: {
      model: get('ANTHROPIC_MODEL', 'anthropic_model', 'us.anthropic.claude-sonnet-4-6-v1'),
      useBedrock: get('CLAUDE_CODE_USE_BEDROCK', 'claude_code_use_bedrock', '1') === '1',
    },

    feishu: {
      appId: get('FEISHU_APP_ID', 'feishu_app_id'),
      appSecret: get('FEISHU_APP_SECRET', 'feishu_app_secret'),
      verificationToken: get('FEISHU_VERIFICATION_TOKEN', 'feishu_verification_token'),
      encryptKey: get('FEISHU_ENCRYPT_KEY', 'feishu_encrypt_key'),
    },

    slack: {
      botToken: get('SLACK_BOT_TOKEN', 'slack_bot_token'),
      signingSecret: get('SLACK_SIGNING_SECRET', 'slack_signing_secret'),
      allowedChannels: get('SLACK_ALLOWED_CHANNELS', 'slack_allowed_channels'),
    },

    teams: {
      appId: get('TEAMS_APP_ID', 'teams_app_id'),
      appPassword: get('TEAMS_APP_PASSWORD', 'teams_app_password'),
    },

    adminApiKey: get('ADMIN_API_KEY', 'admin_api_key'),
    jwtSecret: get('JWT_SECRET', 'jwt_secret'),
  };

  log.info('Configuration loaded', {
    mode: config.mode,
    port: config.port,
    logLevel: config.logLevel,
    region: config.aws.region,
    model: config.claude.model,
    useBedrock: config.claude.useBedrock,
    feishuConfigured: !!(config.feishu.appId && config.feishu.appSecret),
    slackConfigured: !!(config.slack.botToken && config.slack.signingSecret),
    teamsConfigured: !!(config.teams.appId && config.teams.appPassword),
  });

  return config;
}

/**
 * Async config loader that uses a SecretProvider for sensitive fields.
 * Non-sensitive fields still come from env/yaml. Sensitive fields are fetched from the provider.
 */
export async function loadConfigAsync(provider?: SecretProvider, configYamlPath?: string): Promise<ClawConfig> {
  // Start with the sync config for non-sensitive fields
  const config = loadConfig(configYamlPath);

  const secretProvider = provider ?? new EnvSecretProvider();

  // Fetch sensitive fields from the provider
  const secretKeys = [
    'FEISHU_APP_SECRET',
    'FEISHU_ENCRYPT_KEY',
    'SLACK_BOT_TOKEN',
    'SLACK_SIGNING_SECRET',
    'TEAMS_APP_PASSWORD',
    'ADMIN_API_KEY',
    'JWT_SECRET',
  ];

  const secrets = await secretProvider.getMany(secretKeys);

  // Override sensitive config fields if the provider returned non-empty values
  if (secrets.FEISHU_APP_SECRET) config.feishu.appSecret = secrets.FEISHU_APP_SECRET;
  if (secrets.FEISHU_ENCRYPT_KEY) config.feishu.encryptKey = secrets.FEISHU_ENCRYPT_KEY;
  if (secrets.SLACK_BOT_TOKEN) config.slack.botToken = secrets.SLACK_BOT_TOKEN;
  if (secrets.SLACK_SIGNING_SECRET) config.slack.signingSecret = secrets.SLACK_SIGNING_SECRET;
  if (secrets.TEAMS_APP_PASSWORD) config.teams.appPassword = secrets.TEAMS_APP_PASSWORD;
  if (secrets.ADMIN_API_KEY) config.adminApiKey = secrets.ADMIN_API_KEY;
  if (secrets.JWT_SECRET) config.jwtSecret = secrets.JWT_SECRET;

  log.info('Configuration loaded with secret provider');
  return config;
}

/**
 * Minimal YAML parser for flat key: value files.
 * Avoids external dependencies. Supports only simple string values.
 */
export function parseSimpleYaml(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;
    const key = trimmed.slice(0, colonIndex).trim();
    let value = trimmed.slice(colonIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function loadSimpleYaml(filePath: string): Record<string, string> {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const result = parseSimpleYaml(content);
    log.debug('Loaded config.yaml', { filePath, keys: Object.keys(result).length });
    return result;
  } catch (err) {
    log.warn('Failed to load config.yaml', { filePath, error: String(err) });
    return {};
  }
}
