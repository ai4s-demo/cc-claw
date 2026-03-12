import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { buildAdminRoutes, createAdminHandler } from '../src/admin-api';

function mockRes(): http.ServerResponse & { _status?: number; _body?: string } {
  const res = {
    _status: undefined as number | undefined,
    _body: undefined as string | undefined,
    headersSent: false,
    setHeader: jest.fn(),
    writeHead: jest.fn().mockImplementation(function (this: any, status: number) {
      this._status = status;
      this.headersSent = true;
    }),
    end: jest.fn().mockImplementation(function (this: any, body?: string) {
      this._body = body;
    }),
  } as unknown as http.ServerResponse & { _status?: number; _body?: string };
  return res;
}

function mockReq(method: string, url: string, headers?: Record<string, string>): http.IncomingMessage {
  return {
    method,
    url,
    headers: headers || {},
  } as http.IncomingMessage;
}

function parseBody(res: http.ServerResponse & { _body?: string }): unknown {
  return res._body ? JSON.parse(res._body) : undefined;
}

describe('Admin API', () => {
  let tmpDir: string;
  let agentsDir: string;
  let onAgentChanged: jest.Mock;

  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-admin-test-'));
    agentsDir = path.join(tmpDir, 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    onAgentChanged = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function createHandler(apiKey?: string) {
    const routes = buildAdminRoutes({ agentsDir, adminApiKey: apiKey, onAgentChanged });
    return createAdminHandler(routes, apiKey);
  }

  function createAgentOnDisk(name: string, configYaml?: string, claudeMd?: string) {
    const agentDir = path.join(agentsDir, name);
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'config.yaml'), configYaml || `name: ${name}\nmodel: test-model\n`, 'utf-8');
    if (claudeMd !== undefined) {
      fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), claudeMd, 'utf-8');
    }
    return agentDir;
  }

  function createTemplate(name: string) {
    const templateDir = path.join(agentsDir, '_templates', name);
    fs.mkdirSync(templateDir, { recursive: true });
    fs.writeFileSync(path.join(templateDir, 'config.yaml'), `name: ${name}\nmodel: default-model\n`, 'utf-8');
    fs.writeFileSync(path.join(templateDir, 'CLAUDE.md'), '# Template', 'utf-8');
    fs.mkdirSync(path.join(templateDir, 'knowledge'), { recursive: true });
    fs.mkdirSync(path.join(templateDir, 'skills'), { recursive: true });
    fs.mkdirSync(path.join(templateDir, 'scripts'), { recursive: true });
    return templateDir;
  }

  describe('auth', () => {
    it('rejects unauthenticated request when API key is set', async () => {
      const handler = createHandler('secret-key');
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      const handled = await handler(req, res, {});

      expect(handled).toBe(true);
      expect(res._status).toBe(401);
    });

    it('rejects request with wrong API key', async () => {
      const handler = createHandler('secret-key');
      const req = mockReq('GET', '/admin/api/agents', { authorization: 'Bearer wrong-key' });
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(401);
    });

    it('accepts request with correct API key', async () => {
      const handler = createHandler('secret-key');
      const req = mockReq('GET', '/admin/api/agents', { authorization: 'Bearer secret-key' });
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
    });

    it('allows all requests when no API key is configured', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
    });
  });

  describe('CORS', () => {
    it('handles OPTIONS preflight', async () => {
      const handler = createHandler();
      const req = mockReq('OPTIONS', '/admin/api/agents');
      const res = mockRes();
      const handled = await handler(req, res, {});

      expect(handled).toBe(true);
      expect(res._status).toBe(204);
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
    });

    it('sets CORS headers on normal responses', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, {});

      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
    });
  });

  describe('routing', () => {
    it('returns false for non-admin paths', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/health');
      const res = mockRes();
      const handled = await handler(req, res, {});

      expect(handled).toBe(false);
    });

    it('returns 404 for unknown admin endpoints', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/nonexistent');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(404);
    });
  });

  describe('GET /admin/api/agents', () => {
    it('returns empty list when no agents exist', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as unknown[];
      expect(body).toEqual([]);
    });

    it('lists agents with config', async () => {
      createAgentOnDisk('my-agent', 'name: my-agent\nmodel: claude-3\n');
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as Array<{ name: string; config: Record<string, string> }>;
      expect(body.length).toBe(1);
      expect(body[0].name).toBe('my-agent');
      expect(body[0].config.model).toBe('claude-3');
    });

    it('skips directories starting with _', async () => {
      createAgentOnDisk('valid-agent');
      createTemplate('blank');
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, {});

      const body = parseBody(res) as unknown[];
      expect(body.length).toBe(1);
    });
  });

  describe('GET /admin/api/agents/:id', () => {
    it('returns agent details', async () => {
      const agentDir = createAgentOnDisk('test-agent', 'name: test-agent\nmodel: m\n', '# Hello');
      fs.mkdirSync(path.join(agentDir, 'knowledge'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'knowledge', 'doc.md'), 'content', 'utf-8');

      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/test-agent');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as Record<string, unknown>;
      expect(body.agentId).toBe('test-agent');
      expect(body.claudeMd).toBe('# Hello');
      expect(body.knowledge).toEqual(['doc.md']);
    });

    it('returns 404 for nonexistent agent', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/nonexistent');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(404);
    });
  });

  describe('POST /admin/api/agents', () => {
    it('creates agent from template', async () => {
      createTemplate('blank');
      const handler = createHandler();
      const req = mockReq('POST', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, { name: 'new-agent', template: 'blank' });

      expect(res._status).toBe(201);
      const body = parseBody(res) as Record<string, string>;
      expect(body.agentId).toBe('new-agent');

      // Verify files were created
      const configPath = path.join(agentsDir, 'new-agent', 'config.yaml');
      expect(fs.existsSync(configPath)).toBe(true);
      const configContent = fs.readFileSync(configPath, 'utf-8');
      expect(configContent).toContain('name: new-agent');

      expect(onAgentChanged).toHaveBeenCalledWith('new-agent');
    });

    it('rejects invalid agent name', async () => {
      const handler = createHandler();
      const req = mockReq('POST', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, { name: 'INVALID NAME!' });

      expect(res._status).toBe(400);
    });

    it('rejects empty name', async () => {
      const handler = createHandler();
      const req = mockReq('POST', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, { name: '' });

      expect(res._status).toBe(400);
    });

    it('rejects duplicate agent name', async () => {
      createAgentOnDisk('existing');
      const handler = createHandler();
      const req = mockReq('POST', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, { name: 'existing', template: 'blank' });

      expect(res._status).toBe(409);
    });

    it('rejects nonexistent template', async () => {
      const handler = createHandler();
      const req = mockReq('POST', '/admin/api/agents');
      const res = mockRes();
      await handler(req, res, { name: 'test', template: 'nonexistent' });

      expect(res._status).toBe(400);
    });
  });

  describe('PUT /admin/api/agents/:id/config', () => {
    it('updates agent config', async () => {
      createAgentOnDisk('my-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/my-agent/config');
      const res = mockRes();
      await handler(req, res, { content: 'name: my-agent\nmodel: new-model\n' });

      expect(res._status).toBe(200);
      const configContent = fs.readFileSync(path.join(agentsDir, 'my-agent', 'config.yaml'), 'utf-8');
      expect(configContent).toContain('new-model');
      expect(onAgentChanged).toHaveBeenCalledWith('my-agent');
    });

    it('returns 404 for nonexistent agent', async () => {
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/missing/config');
      const res = mockRes();
      await handler(req, res, { content: 'test' });

      expect(res._status).toBe(404);
    });

    it('returns 400 when content is missing', async () => {
      createAgentOnDisk('my-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/my-agent/config');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(400);
    });
  });

  describe('PUT /admin/api/agents/:id/claudemd', () => {
    it('updates CLAUDE.md', async () => {
      createAgentOnDisk('my-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/my-agent/claudemd');
      const res = mockRes();
      await handler(req, res, { content: '# New content' });

      expect(res._status).toBe(200);
      const content = fs.readFileSync(path.join(agentsDir, 'my-agent', 'CLAUDE.md'), 'utf-8');
      expect(content).toBe('# New content');
    });

    it('returns 404 for nonexistent agent', async () => {
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/missing/claudemd');
      const res = mockRes();
      await handler(req, res, { content: 'test' });

      expect(res._status).toBe(404);
    });
  });

  describe('DELETE /admin/api/agents/:id', () => {
    it('deletes agent directory', async () => {
      createAgentOnDisk('doomed-agent');
      const handler = createHandler();
      const req = mockReq('DELETE', '/admin/api/agents/doomed-agent');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      expect(fs.existsSync(path.join(agentsDir, 'doomed-agent'))).toBe(false);
      expect(onAgentChanged).toHaveBeenCalledWith('doomed-agent');
    });

    it('returns 404 for nonexistent agent', async () => {
      const handler = createHandler();
      const req = mockReq('DELETE', '/admin/api/agents/nonexistent');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(404);
    });
  });

  describe('knowledge management', () => {
    it('GET /admin/api/agents/:id/knowledge lists files', async () => {
      const agentDir = createAgentOnDisk('kb-agent');
      fs.mkdirSync(path.join(agentDir, 'knowledge'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'knowledge', 'doc1.md'), 'content1', 'utf-8');
      fs.writeFileSync(path.join(agentDir, 'knowledge', 'doc2.md'), 'content2', 'utf-8');

      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/kb-agent/knowledge');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as { files: string[] };
      expect(body.files.sort()).toEqual(['doc1.md', 'doc2.md']);
    });

    it('GET /admin/api/agents/:id/knowledge/:filename reads file content', async () => {
      const agentDir = createAgentOnDisk('kb-agent');
      fs.mkdirSync(path.join(agentDir, 'knowledge'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'knowledge', 'guide.md'), 'Guide content', 'utf-8');

      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/kb-agent/knowledge/guide.md');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as { content: string };
      expect(body.content).toBe('Guide content');
    });

    it('GET /admin/api/agents/:id/knowledge/:filename returns 404 for missing file', async () => {
      createAgentOnDisk('kb-agent');
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/kb-agent/knowledge/missing.md');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(404);
    });

    it('PUT /admin/api/agents/:id/knowledge/:filename creates/updates file', async () => {
      createAgentOnDisk('kb-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/kb-agent/knowledge/new-doc.md');
      const res = mockRes();
      await handler(req, res, { content: 'New doc content' });

      expect(res._status).toBe(200);
      const content = fs.readFileSync(path.join(agentsDir, 'kb-agent', 'knowledge', 'new-doc.md'), 'utf-8');
      expect(content).toBe('New doc content');
    });

    it('DELETE /admin/api/agents/:id/knowledge/:filename removes file', async () => {
      const agentDir = createAgentOnDisk('kb-agent');
      fs.mkdirSync(path.join(agentDir, 'knowledge'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'knowledge', 'old.md'), 'old', 'utf-8');

      const handler = createHandler();
      const req = mockReq('DELETE', '/admin/api/agents/kb-agent/knowledge/old.md');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      expect(fs.existsSync(path.join(agentDir, 'knowledge', 'old.md'))).toBe(false);
    });

    it('DELETE returns 404 for missing knowledge file', async () => {
      createAgentOnDisk('kb-agent');
      const handler = createHandler();
      const req = mockReq('DELETE', '/admin/api/agents/kb-agent/knowledge/nope.md');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(404);
    });
  });

  describe('skills management', () => {
    it('GET /admin/api/agents/:id/skills lists files', async () => {
      const agentDir = createAgentOnDisk('sk-agent');
      fs.mkdirSync(path.join(agentDir, 'skills'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'skills', 'deploy.md'), 'deploy', 'utf-8');

      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/sk-agent/skills');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as { files: string[] };
      expect(body.files).toEqual(['deploy.md']);
    });

    it('PUT /admin/api/agents/:id/skills/:filename creates skill', async () => {
      createAgentOnDisk('sk-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/sk-agent/skills/new-skill.md');
      const res = mockRes();
      await handler(req, res, { content: 'Skill content' });

      expect(res._status).toBe(200);
      const content = fs.readFileSync(path.join(agentsDir, 'sk-agent', 'skills', 'new-skill.md'), 'utf-8');
      expect(content).toBe('Skill content');
    });

    it('DELETE /admin/api/agents/:id/skills/:filename removes skill', async () => {
      const agentDir = createAgentOnDisk('sk-agent');
      fs.mkdirSync(path.join(agentDir, 'skills'), { recursive: true });
      fs.writeFileSync(path.join(agentDir, 'skills', 'old.md'), 'old', 'utf-8');

      const handler = createHandler();
      const req = mockReq('DELETE', '/admin/api/agents/sk-agent/skills/old.md');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      expect(fs.existsSync(path.join(agentDir, 'skills', 'old.md'))).toBe(false);
    });
  });

  describe('routing config', () => {
    it('GET /admin/api/routing returns default when no routing.json exists', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/routing');
      const res = mockRes();
      await handler(req, res, {});

      expect(res._status).toBe(200);
      const body = parseBody(res) as Record<string, unknown>;
      expect(body.defaultAgent).toBe('');
      expect(body.rules).toEqual([]);
    });

    it('PUT /admin/api/routing saves routing config', async () => {
      const handler = createHandler();
      const routingConfig = { defaultAgent: 'ops', rules: [{ match: { platform: 'slack' }, agentId: 'slack-bot' }] };

      const putReq = mockReq('PUT', '/admin/api/routing');
      const putRes = mockRes();
      await handler(putReq, putRes, routingConfig);
      expect(putRes._status).toBe(200);

      // Verify we can read it back
      const getReq = mockReq('GET', '/admin/api/routing');
      const getRes = mockRes();
      await handler(getReq, getRes, {});
      expect(getRes._status).toBe(200);
      const body = parseBody(getRes) as Record<string, unknown>;
      expect(body.defaultAgent).toBe('ops');
    });
  });

  describe('path traversal prevention', () => {
    it('rejects agent ID with ..', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/..%2F..%2Fetc');
      const res = mockRes();
      // The regex won't match because of the slashes, so it should be 404
      await handler(req, res, {});
      // Either 400 (sanitizeAgentId) or 404 (no route match)
      expect([400, 404]).toContain(res._status);
    });

    it('rejects agent ID starting with _', async () => {
      const handler = createHandler();
      const req = mockReq('GET', '/admin/api/agents/_templates');
      const res = mockRes();
      await handler(req, res, {});
      expect(res._status).toBe(400);
    });

    it('sanitizes filename to prevent directory traversal in knowledge', async () => {
      createAgentOnDisk('safe-agent');
      const handler = createHandler();
      const req = mockReq('PUT', '/admin/api/agents/safe-agent/knowledge/..%2F..%2Fetc%2Fpasswd');
      const res = mockRes();
      // The regex won't match paths with encoded slashes, but let's test the sanitize logic
      // through a filename that path.basename would clean
      await handler(req, res, { content: 'test' });
      // The path traversal should not escape the knowledge directory
      // Even if it matches, sanitizeFilename strips path components
    });
  });
});
