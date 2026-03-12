import * as crypto from 'crypto';

// ─── Types ──────────────────────────────────────────────────────────

export type Role = 'admin' | 'operator' | 'viewer';

export interface TokenPayload {
  userId: string;
  role: Role;
  iat: number;
  exp: number;
}

// ─── JWT HS256 Implementation ───────────────────────────────────────

function base64UrlEncode(data: Buffer | string): string {
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  return buf.toString('base64url');
}

function base64UrlDecode(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

function sign(input: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(input)
    .digest('base64url');
}

/**
 * Generate a JWT token with HS256 signing.
 * Default expiration is 24 hours.
 */
export function generateToken(
  payload: { userId: string; role: Role },
  secret: string,
  expiresInSeconds = 86400,
): string {
  const now = Math.floor(Date.now() / 1000);
  const tokenPayload: TokenPayload = {
    userId: payload.userId,
    role: payload.role,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(tokenPayload));
  const signature = sign(`${header}.${body}`, secret);

  return `${header}.${body}.${signature}`;
}

/**
 * Verify and decode a JWT token.
 * Throws if the token is invalid, expired, or has a bad signature.
 */
export function verifyToken(token: string, secret: string): TokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format');
  }

  const [header, body, signature] = parts;

  // Verify signature
  const expectedSig = sign(`${header}.${body}`, secret);
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
    throw new Error('Invalid token signature');
  }

  // Decode payload
  const payload: TokenPayload = JSON.parse(base64UrlDecode(body).toString('utf-8'));

  // Validate required fields
  if (!payload.userId || !payload.role || !payload.iat || !payload.exp) {
    throw new Error('Invalid token payload');
  }

  // Check expiration
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) {
    throw new Error('Token expired');
  }

  return payload;
}

/**
 * Hash a password using SHA-256. For simple single-user setups where bcrypt
 * is not available without external dependencies.
 * Returns hex-encoded hash.
 */
export function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

/**
 * Verify a password against a stored hash.
 * Supports SHA-256 hex hashes (64 chars) for simple setups.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const computedHash = hashPassword(password);
  // Use timing-safe comparison to prevent timing attacks
  try {
    return crypto.timingSafeEqual(
      Buffer.from(computedHash, 'utf-8'),
      Buffer.from(storedHash, 'utf-8'),
    );
  } catch {
    return false;
  }
}
