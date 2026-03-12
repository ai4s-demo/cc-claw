import { Logger } from './logger';

const log = new Logger('secret-provider');

/**
 * Async interface for retrieving secrets from various backends.
 */
export interface SecretProvider {
  get(key: string): Promise<string>;
  getMany(keys: string[]): Promise<Record<string, string>>;
}

/**
 * Reads secrets from process.env. This is the default (current) behavior.
 */
export class EnvSecretProvider implements SecretProvider {
  async get(key: string): Promise<string> {
    return process.env[key] ?? '';
  }

  async getMany(keys: string[]): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const key of keys) {
      result[key] = process.env[key] ?? '';
    }
    return result;
  }
}

/**
 * Reads secrets from AWS Secrets Manager. Caches the secret JSON blob after first fetch.
 * Falls back to env vars if a key is not found in the secret.
 */
export class AwsSecretsManagerProvider implements SecretProvider {
  private readonly secretName: string;
  private readonly region: string;
  private cache: Record<string, string> | null = null;

  constructor(opts: { secretName: string; region?: string }) {
    this.secretName = opts.secretName;
    this.region = opts.region ?? process.env.AWS_REGION ?? 'us-east-1';
    log.info('AwsSecretsManagerProvider initialized', { secretName: this.secretName, region: this.region });
  }

  private async fetchSecrets(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;

    const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
    const client = new SecretsManagerClient({ region: this.region });

    log.info('Fetching secret from AWS Secrets Manager', { secretName: this.secretName });

    const response = await client.send(
      new GetSecretValueCommand({ SecretId: this.secretName }),
    );

    if (!response.SecretString) {
      log.warn('Secret has no string value', { secretName: this.secretName });
      this.cache = {};
      return this.cache;
    }

    try {
      this.cache = JSON.parse(response.SecretString) as Record<string, string>;
    } catch {
      log.warn('Secret is not valid JSON, treating as empty', { secretName: this.secretName });
      this.cache = {};
    }

    log.info('Secret fetched and cached', { secretName: this.secretName, keyCount: Object.keys(this.cache).length });
    return this.cache;
  }

  async get(key: string): Promise<string> {
    const secrets = await this.fetchSecrets();
    // Return from Secrets Manager if present, otherwise fall back to env
    return secrets[key] ?? process.env[key] ?? '';
  }

  async getMany(keys: string[]): Promise<Record<string, string>> {
    const secrets = await this.fetchSecrets();
    const result: Record<string, string> = {};
    for (const key of keys) {
      result[key] = secrets[key] ?? process.env[key] ?? '';
    }
    return result;
  }
}
