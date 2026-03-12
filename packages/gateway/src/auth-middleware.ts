import * as http from 'http';
import { verifyToken, Role } from '@claw/shared';

export interface AuthResult {
  userId: string;
  role: Role;
}

/**
 * Authenticate an incoming HTTP request.
 *
 * Strategy (in order):
 * 1. If jwtSecret is set, try to verify a JWT from Authorization header or ?token= query param
 * 2. If that fails and adminApiKey is set, try legacy Bearer API key comparison
 * 3. If neither succeeds, throw an error
 *
 * The ?token= query param is supported for EventSource/SSE which cannot set custom headers.
 */
export function authenticateRequest(
  req: http.IncomingMessage,
  adminApiKey?: string,
  jwtSecret?: string,
): AuthResult {
  const authHeader = req.headers.authorization;
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const tokenParam = url.searchParams.get('token');

  // Extract bearer token from header
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : undefined;

  // The token to attempt (from header or query param)
  const token = bearerToken || tokenParam;

  // 1. Try JWT verification if secret is configured
  if (jwtSecret && token) {
    try {
      const payload = verifyToken(token, jwtSecret);
      return { userId: payload.userId, role: payload.role };
    } catch {
      // JWT verification failed; fall through to legacy check
    }
  }

  // 2. Try legacy API key comparison
  if (adminApiKey && token === adminApiKey) {
    return { userId: 'admin', role: 'admin' };
  }

  // 3. No valid auth found
  throw new Error('Unauthorized');
}
