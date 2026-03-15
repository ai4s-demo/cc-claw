import 'dotenv/config';
import { Logger, loadConfig, loadConfigAsync, AwsSecretsManagerProvider } from '@claw/shared';
import { loadAgents, reloadAgent, ClaudeClient, SessionManager, RedisSessionStore, InMemorySessionStore, AgentBuilder, ToolRegistry } from '@claw/runtime';
import { FeishuAdapter } from './adapters/feishu';
import { FeishuWsAdapter } from './adapters/feishu-ws';
import { SlackAdapter } from './adapters/slack';
import { TeamsAdapter } from './adapters/teams';
import { MessageRouter } from './router';
import { MessageHandler } from './message-handler';
import { RateLimiter } from './rate-limiter';
import { createServer, startServer } from './server';
import { PlatformAdapter } from './adapters/types';
import * as path from 'path';

const log = new Logger('main');

async function main(): Promise<void> {
  log.info('ClaudeClaw starting up');

  // Load configuration (use AWS Secrets Manager if AWS_SECRET_NAME is set)
  const awsSecretName = process.env.AWS_SECRET_NAME;
  const config = awsSecretName
    ? await loadConfigAsync(new AwsSecretsManagerProvider({ secretName: awsSecretName }))
    : loadConfig();

  // Load agents
  const agentsDir = path.resolve(process.cwd(), 'agents');
  const agents = loadAgents(agentsDir);

  if (agents.size === 0) {
    log.warn('No agents found, server will start but cannot process messages', { agentsDir });
  }

  const agentNames = Array.from(agents.keys());
  const defaultAgentId = agentNames[0] || 'default';

  log.info('Agents loaded', { agents: agentNames, defaultAgentId });

  // Generate internal API token for agent orchestration
  const internalToken = process.env.CLAW_INTERNAL_TOKEN || generateInternalToken();
  log.info('Internal API token generated', { tokenLength: internalToken.length });

  // Initialize runtime with optional Redis session store
  const sessionStore = process.env.REDIS_URL
    ? new RedisSessionStore({ url: process.env.REDIS_URL })
    : new InMemorySessionStore();
  // Initialize tool registry and agent builder
  const toolsDir = path.resolve(process.cwd(), 'tools');
  const toolRegistry = new ToolRegistry(toolsDir);
  const agentBuilder = new AgentBuilder({ agentsDir, toolsDir });

  const sessions = new SessionManager(undefined, sessionStore);
  const claudeClient = new ClaudeClient(agents, sessions, internalToken, toolRegistry);

  // Initialize adapters
  const adapters = new Map<string, PlatformAdapter>();

  if (config.feishu.appId && config.feishu.appSecret) {
    const feishu = new FeishuAdapter({
      appId: config.feishu.appId,
      appSecret: config.feishu.appSecret,
      verificationToken: config.feishu.verificationToken,
      encryptKey: config.feishu.encryptKey,
      defaultAgentId,
    });
    adapters.set('feishu', feishu);
    log.info('Feishu adapter enabled');
  } else {
    log.warn('Feishu adapter not configured (missing FEISHU_APP_ID / FEISHU_APP_SECRET)');
  }

  if (config.slack.botToken && config.slack.signingSecret) {
    const slack = new SlackAdapter({
      botToken: config.slack.botToken,
      signingSecret: config.slack.signingSecret,
      allowedChannels: config.slack.allowedChannels
        ? config.slack.allowedChannels.split(',').map(c => c.trim()).filter(Boolean)
        : undefined,
      defaultAgentId,
    });
    adapters.set('slack', slack);
    log.info('Slack adapter enabled');
  } else {
    log.warn('Slack adapter not configured (missing SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET)');
  }

  if (config.teams.appId && config.teams.appPassword) {
    const teams = new TeamsAdapter({
      appId: config.teams.appId,
      appPassword: config.teams.appPassword,
      defaultAgentId,
    });
    adapters.set('teams', teams);
    log.info('Teams adapter enabled');
  } else {
    log.warn('Teams adapter not configured (missing TEAMS_APP_ID / TEAMS_APP_PASSWORD)');
  }

  // Initialize rate limiter and message handler
  const rateLimiter = new RateLimiter();
  const router = new MessageRouter(defaultAgentId, agentNames);
  const enableStreaming = process.env.CLAW_STREAMING === '1';
  const messageHandler = new MessageHandler(claudeClient, router, sessions, rateLimiter, enableStreaming);

  // Cleanup timer: prevent memory leaks in recentQueries map on long-running servers
  const cleanupTimer = setInterval(() => {
    messageHandler.cleanupRecentQueries();
  }, 5 * 60 * 1000); // 5 minutes
  cleanupTimer.unref();

  // Agent reload callback for admin API
  const onAgentChanged = (agentId: string) => {
    log.info('Agent changed, reloading', { agentId });
    reloadAgent(agentsDir, agentId, agents);
  };

  // Create and start server
  const serverOpts = {
    port: config.port,
    adapters,
    messageHandler,
    agentNames,
    claudeClient,
    adminApiKey: config.adminApiKey || undefined,
    jwtSecret: config.jwtSecret || undefined,
    agentsDir,
    toolsDir,
    onAgentChanged,
    internalToken,
    agentBuilder,
  };

  const server = createServer(serverOpts);
  startServer(server, config.port, serverOpts);

  // Start WebSocket adapters if configured
  const feishuMode = process.env.FEISHU_MODE || 'webhook';
  if (feishuMode === 'ws' && config.feishu.appId && config.feishu.appSecret) {
    const feishuAdapter = adapters.get('feishu') as FeishuAdapter;
    if (feishuAdapter) {
      log.info('Starting Feishu WebSocket adapter', { mode: feishuMode });
      const wsAdapter = new FeishuWsAdapter({
        appId: config.feishu.appId,
        appSecret: config.feishu.appSecret,
        defaultAgentId,
        messageHandler,
        sendAdapter: feishuAdapter,
      });
      await wsAdapter.connect();
      log.info('Feishu WebSocket adapter started successfully');
    }
  }

  // Graceful shutdown
  const SHUTDOWN_TIMEOUT_MS = 30_000;

  const shutdown = (signal: string) => {
    log.info('Shutdown signal received', { signal });

    // Stop accepting new connections
    server.close(() => {
      log.info('HTTP server closed, all connections drained');
      process.exit(0);
    });

    // Force exit after timeout
    setTimeout(() => {
      log.warn('Graceful shutdown timed out, forcing exit', { timeoutMs: SHUTDOWN_TIMEOUT_MS });
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  log.error('Fatal startup error', { error: String(err), stack: (err as Error).stack });
  process.exit(1);
});

/**
 * Generate a random internal API token for agent orchestration.
 */
function generateInternalToken(): string {
  const crypto = require('crypto');
  return crypto.randomBytes(32).toString('hex');
}
