import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { ClockProvider } from './config.ts';
import type { DatabaseAdapter } from './db.ts';

export interface AuthContext {
  userId: string;
  tenantId: string;
  email: string;
  role: 'owner' | 'analyst';
  isDemoTenant: boolean;
  jti: string;
  authSource: 'bearer' | 'cookie';
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function hashJti(jti: string): string {
  return crypto.createHash('sha256').update(jti, 'utf8').digest('hex');
}

export function signAuthToken(
  payload: {
    userId: string;
    tenantId: string;
    email: string;
    role: 'owner' | 'analyst';
    isDemoTenant: boolean;
    jti?: string;
  },
  jwtSecret: string,
  expiresInSeconds: number = 8 * 3600
): { token: string; jti: string; expiresAt: Date } {
  const jti = payload.jti ?? crypto.randomUUID();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
  const token = jwt.sign(
    {
      sub: payload.userId,
      userId: payload.userId,
      tenantId: payload.tenantId,
      email: payload.email,
      role: payload.role,
      isDemoTenant: payload.isDemoTenant,
      jti,
    },
    jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn: expiresInSeconds,
    }
  );
  return { token, jti, expiresAt };
}

export function verifyAuthToken(token: string, jwtSecret: string): {
  userId: string;
  tenantId: string;
  email: string;
  role: 'owner' | 'analyst';
  isDemoTenant: boolean;
  jti: string;
} {
  const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] }) as {
    userId?: string;
    tenantId?: string;
    email?: string;
    role?: 'owner' | 'analyst';
    isDemoTenant?: boolean;
    jti?: string;
  };
  if (!decoded || !decoded.tenantId || !decoded.userId || !decoded.role || !decoded.jti) {
    throw new Error('Malformed token claims');
  }
  return {
    userId: decoded.userId,
    tenantId: decoded.tenantId,
    email: decoded.email ?? '',
    role: decoded.role,
    isDemoTenant: Boolean(decoded.isDemoTenant),
    jti: decoded.jti,
  };
}

export async function createServerSession(
  db: DatabaseAdapter,
  user: { id: string; tenantId: string; email: string; role: 'owner' | 'analyst'; isDemoTenant: boolean },
  jwtSecret: string,
  clock: ClockProvider,
  expiresInSeconds: number = 8 * 3600
): Promise<{ token: string; jti: string; maxAgeMs: number }> {
  const { token, jti } = signAuthToken(
    {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      role: user.role,
      isDemoTenant: user.isDemoTenant,
    },
    jwtSecret,
    expiresInSeconds
  );
  const now = clock.now();
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000);
  await db.query(
    `INSERT INTO sessions (jti_hash, user_id, tenant_id, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [hashJti(jti), user.id, user.tenantId, expiresAt.toISOString(), now.toISOString()]
  );
  return { token, jti, maxAgeMs: expiresInSeconds * 1000 };
}

export async function revokeServerSession(
  db: DatabaseAdapter,
  jti: string,
  clock: ClockProvider
): Promise<void> {
  await db.query(
    `UPDATE sessions SET revoked_at = $2 WHERE jti_hash = $1`,
    [hashJti(jti), clock.now().toISOString()]
  );
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isSameOriginOrTrusted(req: Request, allowedOrigins: string[]): boolean {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  if (typeof req.headers['x-requested-with'] === 'string' && req.headers['x-requested-with'].toLowerCase() === 'breachclock') {
    return true;
  }
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    if (typeof host === 'string' && originUrl.host === host.split(',')[0].trim()) {
      return true;
    }
    if (allowedOrigins.includes(originUrl.origin)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Authenticates requests via HttpOnly cookie (`bc_session`) or Bearer token, verifies the server-side
 * session has NOT been revoked, enforces CSRF checks on cookie-authenticated mutations, and ALWAYS
 * loads authoritative `role`, `tenantId`, and `isDemoTenant` from PostgreSQL (never trusting stale JWT claims).
 */
export function createAuthMiddleware(
  db: DatabaseAdapter,
  jwtSecret: string,
  clock: ClockProvider,
  allowedOrigins: string[]
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const authHeader = req.headers.authorization;
      let token: string | undefined;
      let authSource: 'bearer' | 'cookie' = 'cookie';

      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice('Bearer '.length).trim();
        authSource = 'bearer';
      } else if (req.cookies && typeof req.cookies.bc_session === 'string') {
        token = req.cookies.bc_session;
        authSource = 'cookie';
      }

      if (!token) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      // CSRF protection on mutating cookie-authenticated endpoints
      if (authSource === 'cookie' && MUTATING_METHODS.has(req.method.toUpperCase())) {
        if (!isSameOriginOrTrusted(req, allowedOrigins)) {
          res.status(403).json({ error: 'CSRF check failed: missing trusted Origin or X-Requested-With header' });
          return;
        }
      }

      let decoded;
      try {
        decoded = verifyAuthToken(token, jwtSecret);
      } catch {
        res.status(401).json({ error: 'Invalid or expired authentication token' });
        return;
      }

      // Validate session is active in DB AND refresh authoritative role/tenant from DB
      const rowRes = await db.query<{
        user_id: string;
        tenant_id: string;
        email: string;
        role: 'owner' | 'analyst';
        is_demo: boolean;
        revoked_at: Date | string | null;
        expires_at: Date | string;
      }>(
        `SELECT u.id AS user_id, u.tenant_id, u.email, u.role, t.is_demo,
                s.revoked_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
         JOIN tenants t ON t.id = u.tenant_id
         WHERE s.jti_hash = $1`,
        [hashJti(decoded.jti)]
      );

      if (rowRes.rows.length === 0) {
        res.status(401).json({ error: 'Session not found or revoked' });
        return;
      }

      const row = rowRes.rows[0];
      if (row.revoked_at !== null || new Date(row.expires_at).getTime() <= clock.now().getTime()) {
        res.status(401).json({ error: 'Session expired or revoked' });
        return;
      }

      req.auth = {
        userId: row.user_id,
        tenantId: row.tenant_id,
        email: row.email,
        role: row.role,
        isDemoTenant: Boolean(row.is_demo),
        jti: decoded.jti,
        authSource,
      };
      next();
    })().catch(next);
  };
}

export function requireOwnerRole(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.auth.role !== 'owner') {
    res.status(403).json({ error: 'Owner role required for this action' });
    return;
  }
  next();
}

/** Per-account sliding-window login throttle preventing credential-stuffing against a specific email. */
export class LoginAttemptThrottle {
  private attempts = new Map<string, { count: number; resetAt: number }>();
  private maxAttempts: number;
  private windowMs: number;

  constructor(maxAttempts: number = 8, windowMs: number = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private key(email: string): string {
    return email.trim().toLowerCase();
  }

  checkBlocked(email: string, nowMs: number = Date.now()): { blocked: boolean; retryAfterSec: number } {
    const entry = this.attempts.get(this.key(email));
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    if (nowMs >= entry.resetAt) {
      this.attempts.delete(this.key(email));
      return { blocked: false, retryAfterSec: 0 };
    }
    if (entry.count >= this.maxAttempts) {
      return { blocked: true, retryAfterSec: Math.ceil((entry.resetAt - nowMs) / 1000) };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  recordFailure(email: string, nowMs: number = Date.now()): void {
    const k = this.key(email);
    const entry = this.attempts.get(k);
    if (!entry || nowMs >= entry.resetAt) {
      this.attempts.set(k, { count: 1, resetAt: nowMs + this.windowMs });
    } else {
      entry.count += 1;
    }
  }

  recordSuccess(email: string): void {
    this.attempts.delete(this.key(email));
  }
}
