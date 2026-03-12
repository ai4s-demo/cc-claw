const BASE = '/admin/api';
const TOKEN_KEY = 'authToken';

function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY) || localStorage.getItem('adminApiKey');
}

function getHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

export async function login(username: string, password: string): Promise<{ token: string; expiresIn: number }> {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  localStorage.setItem(TOKEN_KEY, data.token);
  localStorage.removeItem('adminApiKey');
  return data;
}

export function logout(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem('adminApiKey');
}

export function isAuthenticated(): boolean {
  const token = getToken();
  if (!token) return false;

  // If it looks like a JWT (has 3 dot-separated parts), check expiration
  const parts = token.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.exp && payload.exp <= Math.floor(Date.now() / 1000)) {
        logout();
        return false;
      }
    } catch {
      // If decoding fails, treat as opaque token (legacy API key)
    }
  }

  return true;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: getHeaders(),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// Agents
export const listAgents = () => request<{ name: string; config: Record<string, string> }[]>('GET', '/agents');
export const getAgent = (id: string) => request<{
  agentId: string;
  config: Record<string, string> | null;
  claudeMd: string | null;
  knowledge: string[];
  skills: string[];
  scripts: string[];
}>('GET', `/agents/${id}`);
export const createAgent = (name: string, template: string) => request<{ agentId: string }>('POST', '/agents', { name, template });
export const deleteAgent = (id: string) => request<{ ok: boolean }>('DELETE', `/agents/${id}`);
export const updateConfig = (id: string, content: string) => request<{ ok: boolean }>('PUT', `/agents/${id}/config`, { content });
export const updateClaudeMd = (id: string, content: string) => request<{ ok: boolean }>('PUT', `/agents/${id}/claudemd`, { content });

// Knowledge
export const listKnowledge = (id: string) => request<{ files: string[] }>('GET', `/agents/${id}/knowledge`);
export const getKnowledge = (id: string, filename: string) => request<{ content: string }>('GET', `/agents/${id}/knowledge/${filename}`);
export const updateKnowledge = (id: string, filename: string, content: string) => request<{ ok: boolean }>('PUT', `/agents/${id}/knowledge/${filename}`, { content });
export const deleteKnowledge = (id: string, filename: string) => request<{ ok: boolean }>('DELETE', `/agents/${id}/knowledge/${filename}`);

// Skills
export const listSkills = (id: string) => request<{ files: string[] }>('GET', `/agents/${id}/skills`);
export const updateSkill = (id: string, filename: string, content: string) => request<{ ok: boolean }>('PUT', `/agents/${id}/skills/${filename}`, { content });
export const deleteSkill = (id: string, filename: string) => request<{ ok: boolean }>('DELETE', `/agents/${id}/skills/${filename}`);

// Routing
export const getRouting = () => request<{ defaultAgent: string; rules: unknown[] }>('GET', '/routing');
export const updateRouting = (data: unknown) => request<{ ok: boolean }>('PUT', '/routing', data);

// Chat (legacy non-streaming)
export const chat = (agentId: string, message: string, userId?: string) =>
  request<{ agentId: string; response: string }>('POST', '/chat', { agentId, message, userId: userId || 'admin' });

// Chat SSE streaming
export interface StreamEvent {
  type: 'init' | 'thinking' | 'text' | 'tool_use' | 'done' | 'error';
  data: Record<string, unknown>;
}

export function chatStream(
  agentId: string,
  message: string,
  onEvent: (event: StreamEvent) => void,
  userId?: string,
): () => void {
  const params = new URLSearchParams({
    message,
    agentId,
    userId: userId || 'admin',
  });
  const token = getToken();
  if (token) params.set('token', token);
  const url = `${BASE}/chat/stream?${params}`;

  const es = new EventSource(url);

  const handle = (type: StreamEvent['type']) => (e: MessageEvent) => {
    try {
      onEvent({ type, data: JSON.parse(e.data) });
    } catch {
      onEvent({ type, data: { raw: e.data } });
    }
  };

  es.addEventListener('init', handle('init'));
  es.addEventListener('thinking', handle('thinking'));
  es.addEventListener('text', handle('text'));
  es.addEventListener('tool_use', handle('tool_use'));
  es.addEventListener('done', (e: MessageEvent) => {
    handle('done')(e);
    es.close();
  });
  es.addEventListener('error', (e) => {
    if (e instanceof MessageEvent && e.data) {
      handle('error')(e as MessageEvent);
    }
    es.close();
  });

  // Return abort function
  return () => es.close();
}
