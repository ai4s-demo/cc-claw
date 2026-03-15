import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, parseSimpleYaml, generateToken, verifyPassword, BuildEvent } from '@claw/shared';
import { authenticateRequest } from './auth-middleware';
import { AgentBuilder } from '@claw/runtime';

const log = new Logger('admin-api');

export interface AdminApiOptions {
  agentsDir: string;
  adminApiKey?: string;
  jwtSecret?: string;
  onAgentChanged?: (agentId: string) => void;
  agentBuilder?: AgentBuilder;
}

interface Route {
  method: string;
  pattern: RegExp;
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: unknown,
    params: Record<string, string>,
  ) => Promise<void>;
}

/**
 * Build admin API routes for agent/knowledge/skills/routing management.
 */
export function buildAdminRoutes(opts: AdminApiOptions): Route[] {
  const routes: Route[] = [];

  // --- Agent Management ---

  // GET /admin/api/agents
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/agents$/,
    handler: async (_req, res) => {
      log.info('List agents');
      const agents = listAgents(opts.agentsDir);
      sendJson(res, 200, agents);
    },
  });

  // GET /admin/api/agents/:id
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Get agent', { agentId });

      const agentDir = path.join(opts.agentsDir, agentId);
      if (!fs.existsSync(agentDir)) {
        sendJson(res, 404, { error: 'Agent not found' });
        return;
      }

      const config = readAgentConfig(agentDir);
      const claudeMd = readFileIfExists(path.join(agentDir, 'CLAUDE.md'));
      const knowledge = listDir(path.join(agentDir, 'knowledge'));
      const skills = listDir(path.join(agentDir, 'skills'));
      const scripts = listDir(path.join(agentDir, 'scripts'));

      sendJson(res, 200, { agentId, config, claudeMd, knowledge, skills, scripts });
    },
  });

  // POST /admin/api/agents - create new agent from template
  routes.push({
    method: 'POST',
    pattern: /^\/admin\/api\/agents$/,
    handler: async (_req, res, body) => {
      const payload = body as Record<string, string>;
      const name = payload.name;
      const template = payload.template || 'blank';

      if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
        sendJson(res, 400, { error: 'Invalid agent name. Use lowercase alphanumeric and hyphens.' });
        return;
      }

      log.info('Create agent', { name, template });

      const agentDir = path.join(opts.agentsDir, name);
      if (fs.existsSync(agentDir)) {
        sendJson(res, 409, { error: 'Agent already exists' });
        return;
      }

      const templateDir = path.join(opts.agentsDir, '_templates', template);
      if (!fs.existsSync(templateDir)) {
        sendJson(res, 400, { error: `Template "${template}" not found` });
        return;
      }

      copyDirRecursive(templateDir, agentDir);

      // Update name in config.yaml
      const configPath = path.join(agentDir, 'config.yaml');
      if (fs.existsSync(configPath)) {
        let content = fs.readFileSync(configPath, 'utf-8');
        content = content.replace(/^name:.*$/m, `name: ${name}`);
        fs.writeFileSync(configPath, content, 'utf-8');
      }

      log.info('Agent created', { name, template });
      opts.onAgentChanged?.(name);
      sendJson(res, 201, { agentId: name, template });
    },
  });

  // PUT /admin/api/agents/:id/config
  routes.push({
    method: 'PUT',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/config$/,
    handler: async (_req, res, body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Update agent config', { agentId });

      const agentDir = path.join(opts.agentsDir, agentId);
      if (!fs.existsSync(agentDir)) {
        sendJson(res, 404, { error: 'Agent not found' });
        return;
      }

      const payload = body as Record<string, string>;
      const content = payload.content;
      if (typeof content !== 'string') {
        sendJson(res, 400, { error: 'content field is required' });
        return;
      }

      fs.writeFileSync(path.join(agentDir, 'config.yaml'), content, 'utf-8');
      log.info('Agent config updated', { agentId });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // PUT /admin/api/agents/:id/claudemd
  routes.push({
    method: 'PUT',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/claudemd$/,
    handler: async (_req, res, body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Update agent CLAUDE.md', { agentId });

      const agentDir = path.join(opts.agentsDir, agentId);
      if (!fs.existsSync(agentDir)) {
        sendJson(res, 404, { error: 'Agent not found' });
        return;
      }

      const payload = body as Record<string, string>;
      const content = payload.content;
      if (typeof content !== 'string') {
        sendJson(res, 400, { error: 'content field is required' });
        return;
      }

      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), content, 'utf-8');
      log.info('Agent CLAUDE.md updated', { agentId });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // DELETE /admin/api/agents/:id
  routes.push({
    method: 'DELETE',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Delete agent', { agentId });

      const agentDir = path.join(opts.agentsDir, agentId);
      if (!fs.existsSync(agentDir)) {
        sendJson(res, 404, { error: 'Agent not found' });
        return;
      }

      fs.rmSync(agentDir, { recursive: true, force: true });
      log.info('Agent deleted', { agentId });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // --- Knowledge Management ---

  // GET /admin/api/agents/:id/knowledge
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/knowledge$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('List knowledge files', { agentId });

      const knowledgeDir = path.join(opts.agentsDir, agentId, 'knowledge');
      const files = listDir(knowledgeDir);
      sendJson(res, 200, { agentId, files });
    },
  });

  // GET /admin/api/agents/:id/knowledge/:filename
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/knowledge\/(?<filename>[^/]+)$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      const filename = params.filename;
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Get knowledge file', { agentId, filename });

      const filePath = path.join(opts.agentsDir, agentId, 'knowledge', sanitizeFilename(filename));
      if (!fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File not found' });
        return;
      }

      const content = fs.readFileSync(filePath, 'utf-8');
      sendJson(res, 200, { agentId, filename, content });
    },
  });

  // PUT /admin/api/agents/:id/knowledge/:filename
  routes.push({
    method: 'PUT',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/knowledge\/(?<filename>[^/]+)$/,
    handler: async (_req, res, body, params) => {
      const agentId = sanitizeAgentId(params.id);
      const filename = params.filename;
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Update knowledge file', { agentId, filename });

      const payload = body as Record<string, string>;
      const content = payload.content;
      if (typeof content !== 'string') {
        sendJson(res, 400, { error: 'content field is required' });
        return;
      }

      const knowledgeDir = path.join(opts.agentsDir, agentId, 'knowledge');
      fs.mkdirSync(knowledgeDir, { recursive: true });
      fs.writeFileSync(path.join(knowledgeDir, sanitizeFilename(filename)), content, 'utf-8');
      log.info('Knowledge file updated', { agentId, filename });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // DELETE /admin/api/agents/:id/knowledge/:filename
  routes.push({
    method: 'DELETE',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/knowledge\/(?<filename>[^/]+)$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      const filename = params.filename;
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Delete knowledge file', { agentId, filename });

      const filePath = path.join(opts.agentsDir, agentId, 'knowledge', sanitizeFilename(filename));
      if (!fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File not found' });
        return;
      }

      fs.unlinkSync(filePath);
      log.info('Knowledge file deleted', { agentId, filename });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // --- Skills Management ---

  // GET /admin/api/agents/:id/skills
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/skills$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('List skill files', { agentId });

      const skillsDir = path.join(opts.agentsDir, agentId, 'skills');
      const files = listDir(skillsDir);
      sendJson(res, 200, { agentId, files });
    },
  });

  // PUT /admin/api/agents/:id/skills/:filename
  routes.push({
    method: 'PUT',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/skills\/(?<filename>[^/]+)$/,
    handler: async (_req, res, body, params) => {
      const agentId = sanitizeAgentId(params.id);
      const filename = params.filename;
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Update skill file', { agentId, filename });

      const payload = body as Record<string, string>;
      const content = payload.content;
      if (typeof content !== 'string') {
        sendJson(res, 400, { error: 'content field is required' });
        return;
      }

      const skillsDir = path.join(opts.agentsDir, agentId, 'skills');
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(path.join(skillsDir, sanitizeFilename(filename)), content, 'utf-8');
      log.info('Skill file updated', { agentId, filename });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // DELETE /admin/api/agents/:id/skills/:filename
  routes.push({
    method: 'DELETE',
    pattern: /^\/admin\/api\/agents\/(?<id>[^/]+)\/skills\/(?<filename>[^/]+)$/,
    handler: async (_req, res, _body, params) => {
      const agentId = sanitizeAgentId(params.id);
      const filename = params.filename;
      if (!agentId) {
        sendJson(res, 400, { error: 'Invalid agent ID' });
        return;
      }
      log.info('Delete skill file', { agentId, filename });

      const filePath = path.join(opts.agentsDir, agentId, 'skills', sanitizeFilename(filename));
      if (!fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'File not found' });
        return;
      }

      fs.unlinkSync(filePath);
      log.info('Skill file deleted', { agentId, filename });
      opts.onAgentChanged?.(agentId);
      sendJson(res, 200, { ok: true });
    },
  });

  // --- Routing ---

  // GET /admin/api/routing
  routes.push({
    method: 'GET',
    pattern: /^\/admin\/api\/routing$/,
    handler: async (_req, res) => {
      log.info('Get routing config');

      const routingPath = path.join(opts.agentsDir, '..', 'routing.json');
      if (fs.existsSync(routingPath)) {
        const content = fs.readFileSync(routingPath, 'utf-8');
        sendJson(res, 200, JSON.parse(content));
      } else {
        sendJson(res, 200, { defaultAgent: '', rules: [] });
      }
    },
  });

  // PUT /admin/api/routing
  routes.push({
    method: 'PUT',
    pattern: /^\/admin\/api\/routing$/,
    handler: async (_req, res, body) => {
      log.info('Update routing config');

      const routingPath = path.join(opts.agentsDir, '..', 'routing.json');
      fs.writeFileSync(routingPath, JSON.stringify(body, null, 2), 'utf-8');
      log.info('Routing config updated');
      sendJson(res, 200, { ok: true });
    },
  });

  // --- Tool Registry ---

  if (opts.agentBuilder) {
    const registry = opts.agentBuilder.getToolRegistry();

    // GET /admin/api/tools
    routes.push({
      method: 'GET',
      pattern: /^\/admin\/api\/tools$/,
      handler: async (_req, res) => {
        log.info('List shared tools');
        const tools = registry.listTools();
        sendJson(res, 200, tools);
      },
    });

    // GET /admin/api/tools/:name
    routes.push({
      method: 'GET',
      pattern: /^\/admin\/api\/tools\/(?<name>[^/]+)$/,
      handler: async (_req, res, _body, params) => {
        const name = sanitizeAgentId(params.name);
        if (!name) { sendJson(res, 400, { error: 'Invalid tool name' }); return; }
        const meta = registry.getTool(name);
        if (!meta) { sendJson(res, 404, { error: 'Tool not found' }); return; }
        const yaml = registry.getToolYaml(name);
        sendJson(res, 200, { ...meta, yaml });
      },
    });

    // POST /admin/api/tools
    routes.push({
      method: 'POST',
      pattern: /^\/admin\/api\/tools$/,
      handler: async (_req, res, body) => {
        const payload = body as Record<string, string>;
        if (!payload.name || !payload.yaml) {
          sendJson(res, 400, { error: 'name and yaml fields are required' });
          return;
        }
        try {
          registry.saveTool(payload.name, payload.yaml);
          sendJson(res, 201, { name: payload.name });
        } catch (err) {
          sendJson(res, 400, { error: String(err) });
        }
      },
    });

    // PUT /admin/api/tools/:name
    routes.push({
      method: 'PUT',
      pattern: /^\/admin\/api\/tools\/(?<name>[^/]+)$/,
      handler: async (_req, res, body, params) => {
        const name = sanitizeAgentId(params.name);
        if (!name) { sendJson(res, 400, { error: 'Invalid tool name' }); return; }
        const payload = body as Record<string, string>;
        if (!payload.yaml) { sendJson(res, 400, { error: 'yaml field is required' }); return; }
        registry.saveTool(name, payload.yaml);
        sendJson(res, 200, { ok: true });
      },
    });

    // DELETE /admin/api/tools/:name
    routes.push({
      method: 'DELETE',
      pattern: /^\/admin\/api\/tools\/(?<name>[^/]+)$/,
      handler: async (_req, res, _body, params) => {
        const name = sanitizeAgentId(params.name);
        if (!name) { sendJson(res, 400, { error: 'Invalid tool name' }); return; }
        const deleted = registry.deleteTool(name);
        if (!deleted) { sendJson(res, 404, { error: 'Tool not found' }); return; }
        sendJson(res, 200, { ok: true });
      },
    });

    // GET /admin/api/tools/:name/agents
    routes.push({
      method: 'GET',
      pattern: /^\/admin\/api\/tools\/(?<name>[^/]+)\/agents$/,
      handler: async (_req, res, _body, params) => {
        const name = sanitizeAgentId(params.name);
        if (!name) { sendJson(res, 400, { error: 'Invalid tool name' }); return; }
        const agents = registry.findAgentsUsingTool(name, opts.agentsDir);
        sendJson(res, 200, { tool: name, agents });
      },
    });

    // --- Agent Builder ---

    const builder = opts.agentBuilder;
    const activeSseStreams = new Map<string, Array<(event: BuildEvent) => void>>();

    // POST /admin/api/agents/generate
    routes.push({
      method: 'POST',
      pattern: /^\/admin\/api\/agents\/generate$/,
      handler: async (_req, res, body) => {
        const payload = body as Record<string, unknown>;
        const description = payload.description as string;
        if (!description) {
          sendJson(res, 400, { error: 'description field is required' });
          return;
        }

        const request = {
          description,
          forkFrom: payload.forkFrom as string | undefined,
          options: payload.options as { agentName?: string; model?: string } | undefined,
        };

        // Start build in background, collect events
        let buildId = '';
        const events: BuildEvent[] = [];

        (async () => {
          for await (const event of builder.build(request)) {
            if (!buildId) {
              const state = [...(builder as any).builds.entries()].pop();
              if (state) buildId = state[0];
            }
            events.push(event);
            // Notify any SSE listeners
            const listeners = activeSseStreams.get(buildId);
            if (listeners) {
              for (const cb of listeners) cb(event);
            }
          }
        })().catch(err => {
          log.error('Build background error', { error: String(err) });
        });

        // Wait a moment for analyze to start so we have the buildId
        await new Promise(r => setTimeout(r, 100));
        const state = [...(builder as any).builds.entries()].pop();
        buildId = state ? state[0] : `bld_unknown`;

        sendJson(res, 201, {
          buildId,
          streamUrl: `/admin/api/agents/generate/${buildId}/stream`,
        });
      },
    });

    // GET /admin/api/agents/generate/:buildId/stream (SSE)
    routes.push({
      method: 'GET',
      pattern: /^\/admin\/api\/agents\/generate\/(?<buildId>[^/]+)\/stream$/,
      handler: async (_req, res, _body, params) => {
        const buildId = params.buildId;
        const state = builder.getBuildState(buildId);
        if (!state) {
          sendJson(res, 404, { error: 'Build not found' });
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });

        const send = (event: BuildEvent) => {
          res.write(`event: ${event.stage}\ndata: ${JSON.stringify(event)}\n\n`);
        };

        // Register listener
        if (!activeSseStreams.has(buildId)) activeSseStreams.set(buildId, []);
        activeSseStreams.get(buildId)!.push(send);

        // Keep alive
        const keepAlive = setInterval(() => {
          res.write(': keepalive\n\n');
        }, 15000);

        _req.on('close', () => {
          clearInterval(keepAlive);
          const listeners = activeSseStreams.get(buildId);
          if (listeners) {
            const idx = listeners.indexOf(send);
            if (idx >= 0) listeners.splice(idx, 1);
            if (listeners.length === 0) activeSseStreams.delete(buildId);
          }
        });
      },
    });

    // GET /admin/api/agents/generate/:buildId
    routes.push({
      method: 'GET',
      pattern: /^\/admin\/api\/agents\/generate\/(?<buildId>[^/]+)$/,
      handler: async (_req, res, _body, params) => {
        const state = builder.getBuildState(params.buildId);
        if (!state) { sendJson(res, 404, { error: 'Build not found' }); return; }
        sendJson(res, 200, state);
      },
    });

    // POST /admin/api/agents/generate/:buildId/confirm
    routes.push({
      method: 'POST',
      pattern: /^\/admin\/api\/agents\/generate\/(?<buildId>[^/]+)\/confirm$/,
      handler: async (_req, res, _body, params) => {
        try {
          const result = await builder.deploy(params.buildId);
          opts.onAgentChanged?.(result.agentId);
          sendJson(res, 200, { ...result, status: 'deployed' });
        } catch (err) {
          sendJson(res, 400, { error: String(err) });
        }
      },
    });

    // POST /admin/api/agents/generate/:buildId/refine
    routes.push({
      method: 'POST',
      pattern: /^\/admin\/api\/agents\/generate\/(?<buildId>[^/]+)\/refine$/,
      handler: async (_req, res, body, params) => {
        const payload = body as Record<string, string>;
        if (!payload.feedback) {
          sendJson(res, 400, { error: 'feedback field is required' });
          return;
        }

        // Run refine in background
        (async () => {
          for await (const event of builder.refine(params.buildId, payload.feedback)) {
            const listeners = activeSseStreams.get(params.buildId);
            if (listeners) {
              for (const cb of listeners) cb(event);
            }
          }
        })().catch(err => {
          log.error('Refine error', { buildId: params.buildId, error: String(err) });
        });

        sendJson(res, 200, { status: 'refining' });
      },
    });

    // POST /admin/api/agents/generate/:buildId/cancel
    routes.push({
      method: 'POST',
      pattern: /^\/admin\/api\/agents\/generate\/(?<buildId>[^/]+)\/cancel$/,
      handler: async (_req, res, _body, params) => {
        const cancelled = builder.cancel(params.buildId);
        if (!cancelled) { sendJson(res, 404, { error: 'Build not found' }); return; }
        activeSseStreams.delete(params.buildId);
        sendJson(res, 200, { status: 'cancelled' });
      },
    });
  }

  // --- Auth ---

  // POST /admin/api/auth/login
  routes.push({
    method: 'POST',
    pattern: /^\/admin\/api\/auth\/login$/,
    handler: async (_req, res, body) => {
      if (!opts.jwtSecret) {
        sendJson(res, 501, { error: 'JWT authentication is not configured' });
        return;
      }

      const payload = body as Record<string, string>;
      const username = payload.username;
      const password = payload.password;

      if (!username || !password) {
        sendJson(res, 400, { error: 'username and password are required' });
        return;
      }

      // Validate credentials against env vars
      const authenticated = validateCredentials(username, password);
      if (!authenticated) {
        log.warn('Failed login attempt', { username });
        sendJson(res, 401, { error: 'Invalid credentials' });
        return;
      }

      const expiresInSeconds = 86400; // 24h
      const token = generateToken(
        { userId: username, role: 'admin' },
        opts.jwtSecret,
        expiresInSeconds,
      );

      log.info('Login successful', { username });
      sendJson(res, 200, { token, expiresIn: expiresInSeconds });
    },
  });

  return routes;
}

/**
 * Create a middleware-style handler that matches admin routes with auth and CORS.
 */
export function createAdminHandler(
  routes: Route[],
  adminApiKey?: string,
  jwtSecret?: string,
): (req: http.IncomingMessage, res: http.ServerResponse, body: unknown) => Promise<boolean> {
  return async (req, res, body) => {
    const method = req.method || 'GET';
    const url = req.url || '/';

    // Only handle /admin/api/* paths (but skip /admin/api/chat which is handled by main routes)
    if (!url.startsWith('/admin/api/')) return false;
    if (url === '/admin/api/chat' || url.startsWith('/admin/api/chat/stream')) return false;

    // CORS preflight
    if (method === 'OPTIONS') {
      setCorsHeaders(res, req);
      res.writeHead(204);
      res.end();
      return true;
    }

    // CORS headers on all responses
    setCorsHeaders(res, req);

    // Auth check (skip for login endpoint)
    const isLoginEndpoint = url === '/admin/api/auth/login' && method === 'POST';
    if ((adminApiKey || jwtSecret) && !isLoginEndpoint) {
      try {
        const auth = authenticateRequest(req, adminApiKey, jwtSecret);

        // RBAC: viewer role can only access GET endpoints
        if (auth.role === 'viewer' && method !== 'GET') {
          log.warn('Forbidden: viewer role attempted write', { url, method, userId: auth.userId });
          sendJson(res, 403, { error: 'Forbidden: insufficient permissions' });
          return true;
        }

        // RBAC: operator role can GET + PUT/POST but not DELETE
        if (auth.role === 'operator' && method === 'DELETE') {
          log.warn('Forbidden: operator role attempted delete', { url, method, userId: auth.userId });
          sendJson(res, 403, { error: 'Forbidden: insufficient permissions' });
          return true;
        }
      } catch {
        log.warn('Unauthorized admin API request', { url, method });
        sendJson(res, 401, { error: 'Unauthorized' });
        return true;
      }
    }

    // Match route
    for (const route of routes) {
      if (route.method !== method) continue;
      const match = url.match(route.pattern);
      if (match) {
        const params = match.groups || {};
        log.debug('Admin route matched', { method, url, params });
        try {
          await route.handler(req, res, body, params);
        } catch (err) {
          log.error('Admin route handler error', { method, url, error: String(err) });
          if (!res.headersSent) {
            sendJson(res, 500, { error: 'Internal server error' });
          }
        }
        return true;
      }
    }

    // No matching admin route
    sendJson(res, 404, { error: 'Admin endpoint not found' });
    return true;
  };
}

// --- Helpers ---

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

const CORS_ALLOWED_ORIGINS: string[] | null = (() => {
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  if (!raw) {
    log.warn('CORS_ALLOWED_ORIGINS not set, allowing all origins (not recommended for production)');
    return null;
  }
  return raw.split(',').map(o => o.trim()).filter(Boolean);
})();

function setCorsHeaders(res: http.ServerResponse, req?: http.IncomingMessage): void {
  if (CORS_ALLOWED_ORIGINS && req) {
    const origin = req.headers.origin || '';
    if (CORS_ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    // If origin not in the allowed list, don't set Access-Control-Allow-Origin at all
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function listAgents(agentsDir: string): Array<{ name: string; config: Record<string, string> }> {
  if (!fs.existsSync(agentsDir)) return [];

  const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  const agents: Array<{ name: string; config: Record<string, string> }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
    const agentDir = path.join(agentsDir, entry.name);
    const config = readAgentConfig(agentDir);
    if (config) {
      agents.push({ name: entry.name, config });
    }
  }

  return agents;
}

function readAgentConfig(agentDir: string): Record<string, string> | null {
  const configPath = path.join(agentDir, 'config.yaml');
  if (!fs.existsSync(configPath)) return null;

  const raw = fs.readFileSync(configPath, 'utf-8');
  return parseSimpleYaml(raw);
}

function readFileIfExists(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf-8');
}

function listDir(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath).filter(f => !f.startsWith('.'));
}

function sanitizeFilename(name: string): string {
  // Prevent path traversal
  return path.basename(name);
}

function sanitizeAgentId(id: string): string | null {
  // Prevent path traversal: reject IDs containing ".." or path separators
  if (id.includes('..') || id.includes('/') || id.includes('\\') || id.startsWith('_')) {
    return null;
  }
  return id;
}

/**
 * Validate login credentials against environment variables.
 * Supports two modes:
 * - Simple: ADMIN_USERNAME + ADMIN_PASSWORD env vars (single user)
 * - Multi-user: ADMIN_USERS env var (format: "user1:sha256hash,user2:sha256hash")
 */
function validateCredentials(username: string, password: string): boolean {
  // Try multi-user mode first
  const adminUsers = process.env.ADMIN_USERS;
  if (adminUsers) {
    for (const entry of adminUsers.split(',')) {
      const colonIndex = entry.indexOf(':');
      if (colonIndex === -1) continue;
      const user = entry.slice(0, colonIndex).trim();
      const hash = entry.slice(colonIndex + 1).trim();
      if (user === username && verifyPassword(password, hash)) {
        return true;
      }
    }
    return false;
  }

  // Fall back to simple single-user mode
  const adminUsername = process.env.ADMIN_USERNAME;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminUsername && adminPassword) {
    return username === adminUsername && password === adminPassword;
  }

  return false;
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
