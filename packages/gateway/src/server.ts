import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '@claw/shared';
import { ClaudeClient, StreamChunk, AgentBuilder } from '@claw/runtime';
import { PlatformAdapter, PlatformMessage } from './adapters/types';
import { MessageHandler } from './message-handler';
import { buildAdminRoutes, createAdminHandler } from './admin-api';
import { authenticateRequest } from './auth-middleware';

const log = new Logger('server');

interface Route {
  method: string;
  path: string;
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: unknown) => Promise<void>;
}

export interface ServerOptions {
  port: number;
  adapters: Map<string, PlatformAdapter>;
  messageHandler: MessageHandler;
  claudeClient?: ClaudeClient;
  agentNames: string[];
  adminApiKey?: string;
  jwtSecret?: string;
  agentsDir?: string;
  toolsDir?: string;
  onAgentChanged?: (agentId: string) => void;
  internalToken?: string;
  agentBuilder?: AgentBuilder;
}

export function createServer(opts: ServerOptions): http.Server {
  const routes: Route[] = [];

  const startedAt = Date.now();

  // GET /health (simple, for ALB)
  routes.push({
    method: 'GET',
    path: '/health',
    handler: async (req, res) => {
      // If request is exactly /health/detailed, return detailed info
      if (req.url === '/health/detailed') {
        const memUsage = process.memoryUsage();
        const body = {
          status: 'ok',
          uptime: Math.round((Date.now() - startedAt) / 1000),
          agents: opts.agentNames,
          channels: Array.from(opts.adapters.keys()),
          memory: {
            rss: Math.round(memUsage.rss / 1024 / 1024),
            heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
            heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
          },
          nodeVersion: process.version,
          timestamp: new Date().toISOString(),
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
        return;
      }

      // Simple health for ALB
      const body = {
        status: 'ok',
        agents: opts.agentNames,
        channels: Array.from(opts.adapters.keys()),
        timestamp: new Date().toISOString(),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
  });

  // POST /internal/agent-query -> internal sub-agent invocation
  routes.push({
    method: 'POST',
    path: '/internal/agent-query',
    handler: async (req, res, body) => {
      if (!opts.claudeClient) {
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'ClaudeClient not available' }));
        return;
      }

      // Authenticate with internal token
      const token = req.headers['x-internal-token'];
      if (!opts.internalToken || token !== opts.internalToken) {
        log.warn('Unauthorized internal API request', { hasToken: !!token, hasExpectedToken: !!opts.internalToken });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const payload = body as import('@claw/shared').SubAgentQueryOptions;
      const { agentId, message, parentAgentId, userId, platform, timeoutMs } = payload;

      if (!agentId || !message) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'agentId and message are required' }));
        return;
      }

      log.info('Internal sub-agent query', {
        agentId,
        parentAgentId,
        userId,
        platform,
        messageLength: message.length,
        requestedTimeoutMs: timeoutMs,
      });

      try {
        const startMs = Date.now();

        // Get sub-agent config to calculate effective timeout
        const subAgentConfig = opts.claudeClient.getAgentConfig(agentId);
        if (!subAgentConfig) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text: `Error: Agent "${agentId}" not found`, durationMs: 0, truncated: false, agentId }));
          return;
        }

        // Calculate effective timeout: min(requested, sub-agent config, 300s default)
        const effectiveTimeoutMs = Math.min(
          timeoutMs || 300000,
          subAgentConfig.timeoutMs || 300000
        );

        // Invoke sub-agent through ClaudeClient
        const result = await opts.claudeClient.query({
          userMessage: message,
          platform: platform || 'internal',
          userId: userId || parentAgentId,
          userName: userId || parentAgentId,
          agentId,
        });

        const durationMs = Date.now() - startMs;

        // Truncate result if needed
        const maxLength = parseInt(process.env.MAX_SUB_AGENT_RESULT_LENGTH || '4000', 10);
        let text = result.text;
        let truncated = false;
        if (text.length > maxLength) {
          text = text.substring(0, maxLength) + `\n... (result truncated to ${maxLength} chars)`;
          truncated = true;
        }

        log.info('Sub-agent query completed', {
          agentId,
          parentAgentId,
          durationMs,
          resultLength: text.length,
          truncated,
        });

        const response: import('@claw/shared').SubAgentQueryResult = {
          text,
          durationMs,
          truncated,
          agentId,
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(response));
      } catch (error) {
        const durationMs = Date.now() - Date.now();
        log.error('Sub-agent query error', { agentId, error: String(error) });

        // Return error as text (not HTTP error) so MCP tool sees it as a result
        const response: import('@claw/shared').SubAgentQueryResult = {
          text: `Error invoking agent "${agentId}": ${String(error)}`,
          durationMs,
          truncated: false,
          agentId,
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(response));
      }
    },
  });

  // POST /api/messages/:platform -> webhook handler
  // Track which platforms need raw HTTP (e.g. Teams/Bot Framework)
  const rawHttpPlatforms = new Set<string>();
  for (const [platform, adapter] of opts.adapters) {
    if ((adapter as any).requiresRawHttp) {
      rawHttpPlatforms.add(platform);
    }
    routes.push({
      method: 'POST',
      path: `/api/messages/${platform}`,
      handler: async (req, res, body) => {
        log.info('Webhook received', { platform, url: req.url });

        // Check for feedback action first (before normal message handling)
        if (adapter.parseFeedbackAction) {
          const feedbackAction = adapter.parseFeedbackAction(body);
          if (feedbackAction && opts.claudeClient) {
            try {
              const memoryStore = opts.claudeClient.getMemoryStore(feedbackAction.agentId);
              memoryStore.addFeedback(
                feedbackAction.userQuery,
                feedbackAction.agentResponse,
                feedbackAction.sentiment
              );

              log.info('Feedback recorded', {
                agentId: feedbackAction.agentId,
                userId: feedbackAction.userId,
                sentiment: feedbackAction.sentiment,
              });

              // Acknowledge with a success response (webhook already responded by adapter)
              if (!res.headersSent) {
                res.writeHead(200);
                res.end();
              }
            } catch (err) {
              log.error('Failed to record feedback', { error: String(err) });
              if (!res.headersSent) {
                res.writeHead(500);
                res.end();
              }
            }
            return;
          }
        }

        // Normal message handling
        const msg = await adapter.handleWebhook(req, res, body);
        if (msg) {
          // Process asynchronously so we don't block the webhook response
          opts.messageHandler.handleMessage(adapter, msg).catch((err) => {
            log.error('Message handling failed', { platform, error: String(err) });
          });
        }
      },
    });
  }

  // POST /admin/api/chat -> direct chat (testing)
  routes.push({
    method: 'POST',
    path: '/admin/api/chat',
    handler: async (req, res, body) => {
      // Auth check
      if (opts.adminApiKey || opts.jwtSecret) {
        try {
          authenticateRequest(req, opts.adminApiKey, opts.jwtSecret);
        } catch {
          log.warn('Unauthorized admin API request');
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      const payload = body as Record<string, string>;
      const agentId = payload.agentId || opts.agentNames[0];
      const text = payload.message || '';
      const userId = payload.userId || 'admin';

      if (!text) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'message is required' }));
        return;
      }

      log.info('Admin chat request', { agentId, userId, textLength: text.length });

      const msg: PlatformMessage = {
        text,
        userId,
        userName: userId,
        conversationId: `admin:${userId}`,
        platform: 'admin',
        agentId,
        replyContext: null,
      };

      try {
        let capturedReply = '';
        const captureAdapter: PlatformAdapter = {
          platform: 'admin',
          handleWebhook: async () => null,
          sendTyping: async () => {},
          sendReply: async (_msg, replyText) => { capturedReply = replyText; },
        };

        await opts.messageHandler.handleMessage(captureAdapter, msg);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ agentId, response: capturedReply }));
      } catch (error) {
        log.error('Admin chat error', { error: String(error) });
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String(error) }));
      }
    },
  });

  // GET /admin/api/chat/stream -> SSE streaming chat
  routes.push({
    method: 'GET',
    path: '/admin/api/chat/stream',
    handler: async (req, res) => {
      if (!opts.claudeClient) {
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Streaming not available' }));
        return;
      }

      // Parse query params
      const url = new URL(req.url || '/', `http://${req.headers.host}`);

      // Auth check (authenticateRequest supports both header and ?token= query param)
      if (opts.adminApiKey || opts.jwtSecret) {
        try {
          authenticateRequest(req, opts.adminApiKey, opts.jwtSecret);
        } catch {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }
      const message = url.searchParams.get('message') || '';
      const agentId = url.searchParams.get('agentId') || opts.agentNames[0];
      const userId = url.searchParams.get('userId') || 'admin';

      if (!message) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'message query parameter is required' }));
        return;
      }

      log.info('SSE stream request', { agentId, userId, messageLength: message.length });

      // Set up SSE headers
      const corsOrigin = getCorsOrigin(req);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': corsOrigin,
        ...(corsOrigin !== '*' ? { 'Vary': 'Origin' } : {}),
      });

      const sendSSE = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      let aborted = false;
      req.on('close', () => { aborted = true; });

      try {
        const stream = opts.claudeClient.queryStream({
          userMessage: message,
          platform: 'admin',
          userId,
          userName: userId,
          agentId,
        });

        for await (const chunk of stream) {
          if (aborted) break;

          switch (chunk.type) {
            case 'init':
              sendSSE('init', { sessionId: chunk.sessionId });
              break;
            case 'thinking':
              sendSSE('thinking', { preview: chunk.content, turn: chunk.turn });
              break;
            case 'text':
              sendSSE('text', { text: chunk.content, turn: chunk.turn });
              break;
            case 'tool_use':
              sendSSE('tool_use', {
                tool: chunk.toolName,
                input: chunk.toolInput,
                turn: chunk.turn,
              });
              break;
            case 'done':
              sendSSE('done', {
                sessionId: chunk.sessionId,
                fullText: chunk.content,
                turns: chunk.turn,
                durationMs: chunk.durationMs,
              });
              break;
            case 'error':
              sendSSE('error', { message: chunk.content });
              break;
          }
        }
      } catch (error) {
        log.error('SSE stream error', { error: String(error) });
        if (!aborted) {
          sendSSE('error', { message: String(error) });
        }
      } finally {
        if (!aborted) {
          res.end();
        }
      }
    },
  });

  // Build admin API handler
  const adminRoutes = opts.agentsDir
    ? buildAdminRoutes({
        agentsDir: opts.agentsDir,
        adminApiKey: opts.adminApiKey,
        jwtSecret: opts.jwtSecret,
        onAgentChanged: opts.onAgentChanged,
        agentBuilder: opts.agentBuilder,
      })
    : [];
  const adminHandler = createAdminHandler(adminRoutes, opts.adminApiKey, opts.jwtSecret);

  const server = http.createServer(async (req, res) => {
    const startMs = Date.now();
    const method = req.method || 'GET';
    const url = req.url || '/';

    log.debug('Request received', { method, url });

    // For platforms that need raw HTTP (e.g. Teams/Bot Framework),
    // skip body parsing and let the adapter handle it directly.
    const matchedPlatform = url.match(/^\/api\/messages\/(\w+)/)?.[1];
    const skipBodyParse = matchedPlatform && rawHttpPlatforms.has(matchedPlatform);

    // Parse body for POST/PUT/DELETE (unless raw HTTP is needed)
    let body: unknown = {};
    if ((method === 'POST' || method === 'PUT' || method === 'DELETE') && !skipBodyParse) {
      try {
        const result = await readBody(req);
        body = result.parsed;
        // Store raw body on request for signature verification (e.g. Slack HMAC)
        (req as unknown as Record<string, unknown>).rawBody = result.raw;
      } catch (err) {
        log.warn('Failed to read request body', { error: String(err), url });
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request body too large' }));
        return;
      }
    }

    // Try admin API routes first
    if (url.startsWith('/admin/api/') || (method === 'OPTIONS' && url.startsWith('/admin/'))) {
      try {
        const handled = await adminHandler(req, res, body);
        if (handled) {
          const durationMs = Date.now() - startMs;
          log.info('Request completed', { method, url, statusCode: res.statusCode, durationMs });
          return;
        }
      } catch (err) {
        log.error('Admin handler error', { method, url, error: String(err) });
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal server error' }));
        }
        return;
      }
    }

    // Serve admin UI static files
    if (method === 'GET' && url.startsWith('/admin') && !url.startsWith('/admin/api/')) {
      const handled = serveAdminStatic(url, res);
      if (handled) {
        const durationMs = Date.now() - startMs;
        log.debug('Static file served', { url, durationMs });
        return;
      }
    }

    // Match route
    const route = routes.find(r => r.method === method && url.startsWith(r.path));

    if (route) {
      try {
        await route.handler(req, res, body);
      } catch (err) {
        log.error('Route handler error', { method, url, error: String(err) });
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal server error' }));
        }
      }
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }

    const durationMs = Date.now() - startMs;
    log.info('Request completed', { method, url, statusCode: res.statusCode, durationMs });
  });

  return server;
}

const MAX_BODY_SIZE = 1024 * 1024; // 1 MB

function readBody(req: http.IncomingMessage): Promise<{ parsed: unknown; raw: string }> {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk: Buffer | string) => {
      size += typeof chunk === 'string' ? chunk.length : chunk.byteLength;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      try {
        resolve({ parsed: JSON.parse(data), raw: data });
      } catch {
        log.warn('Failed to parse request body as JSON', { size: data.length });
        resolve({ parsed: {}, raw: data });
      }
    });
    req.on('error', (err) => {
      reject(err);
    });
  });
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveAdminStatic(url: string, res: http.ServerResponse): boolean {
  // Try to find admin dist directory (adjacent package)
  const adminDist = path.resolve(__dirname, '../../admin/dist');
  if (!fs.existsSync(adminDist)) return false;

  // Strip /admin prefix
  let filePath = url.replace(/^\/admin/, '') || '/index.html';
  if (filePath === '/' || filePath === '') filePath = '/index.html';

  let fullPath = path.resolve(adminDist, filePath.replace(/^\//, ''));

  // Prevent path traversal: ensure resolved path is within adminDist
  if (!fullPath.startsWith(adminDist + path.sep) && fullPath !== adminDist) {
    return false;
  }

  // SPA fallback: if file doesn't exist and no extension, serve index.html
  if (!fs.existsSync(fullPath)) {
    const ext = path.extname(filePath);
    if (!ext) {
      fullPath = path.join(adminDist, 'index.html');
    } else {
      return false;
    }
  }

  if (!fs.existsSync(fullPath)) return false;

  const ext = path.extname(fullPath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  const content = fs.readFileSync(fullPath);
  res.writeHead(200, { 'Content-Type': contentType });
  res.end(content);
  return true;
}

const CORS_ALLOWED_ORIGINS: string[] | null = (() => {
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  if (!raw) return null;
  return raw.split(',').map(o => o.trim()).filter(Boolean);
})();

function getCorsOrigin(req: http.IncomingMessage): string {
  if (!CORS_ALLOWED_ORIGINS) return '*';
  const origin = req.headers.origin || '';
  if (CORS_ALLOWED_ORIGINS.includes(origin)) return origin;
  return '';
}

export function startServer(server: http.Server, port: number, opts: ServerOptions): void {
  server.listen(port, () => {
    log.info('Server started', { port });
    log.info('Endpoints available:', {
      health: `GET  http://localhost:${port}/health`,
      adminChat: `POST http://localhost:${port}/admin/api/chat`,
      adminStream: `GET  http://localhost:${port}/admin/api/chat/stream?message=...&agentId=...`,
      webhooks: Array.from(opts.adapters.keys()).map(p => `POST http://localhost:${port}/api/messages/${p}`),
    });
    log.info('Startup summary', {
      agents: opts.agentNames,
      adapters: Array.from(opts.adapters.keys()),
    });
  });
}
