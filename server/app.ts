import crypto from 'node:crypto';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import {
  assertSafeAzureConfig,
  AzureBlobStorageAdapter,
  AzureKeyVaultSecretsManager,
  AzureServiceBusJobQueue,
  InProcessJobQueue,
  LocalSimulatedObjectStorage,
  type JobQueueAdapter,
  type SecretsManager,
} from '../src/lib/cloud/index.ts';
import { containsRawPii } from '../src/lib/detectors/index.ts';
import {
  createAuthMiddleware,
  createServerSession,
  LoginAttemptThrottle,
  requireOwnerRole,
  revokeServerSession,
} from './auth.ts';
import { assertProductionConfig, loadConfig, SystemClock, type AppConfig } from './config.ts';
import { createDatabaseAdapter, initializeSchema, type DatabaseAdapter } from './db.ts';
import { LedgerService } from './ledgerService.ts';
import { sanitizePlainText, validateUploadedFile } from './security.ts';
import { DbEnvelopeSecretsManager } from './secretsVault.ts';
import { BreachClockCoreService } from './services.ts';

// Precomputed dummy hash for constant-time login comparison on unknown emails (prevents timing oracle)
const DUMMY_BCRYPT_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

export interface BreachClockRuntime {
  app: express.Express;
  config: AppConfig;
  clock: SystemClock;
  db: DatabaseAdapter;
  localStorage: LocalSimulatedObjectStorage;
  ledger: LedgerService;
  core: BreachClockCoreService;
  queue: JobQueueAdapter;
  stop: () => Promise<void>;
}

function shouldUseSecureCookie(req: Request, config: AppConfig): boolean {
  if (config.nodeEnv === 'production') return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return req.secure;
}

function setSessionCookie(req: Request, res: Response, token: string, maxAgeMs: number, config: AppConfig) {
  const secure = shouldUseSecureCookie(req, config);
  res.cookie('bc_session', token, {
    httpOnly: true,
    sameSite: secure ? 'none' : 'lax',
    secure,
    partitioned: secure,
    maxAge: maxAgeMs,
    path: '/',
  });
}

export async function createBreachClockApp(
  configOverrides?: Partial<AppConfig>,
  existingClock?: SystemClock
): Promise<BreachClockRuntime> {
  const config = loadConfig(configOverrides);
  assertProductionConfig(config);

  const clock = existingClock ?? new SystemClock();
  const db = createDatabaseAdapter(config.databaseUrl);
  await initializeSchema(db);

  const localStorage = new LocalSimulatedObjectStorage();
  await localStorage.startHttpServer(config.demoObjectPort);
  const azureStorage = new AzureBlobStorageAdapter();

  const secrets: SecretsManager =
    config.cloudProvider === 'azure' && config.azureKeyVaultUrl
      ? new AzureKeyVaultSecretsManager(config.azureKeyVaultUrl)
      : new DbEnvelopeSecretsManager(db, config.masterEncryptionKeyHex);

  const queue: JobQueueAdapter =
    config.cloudProvider === 'azure' && config.azureServiceBusConnectionString
      ? new AzureServiceBusJobQueue(
          config.azureServiceBusConnectionString,
          config.azureServiceBusQueueName
        )
      : new InProcessJobQueue();

  const ledger = new LedgerService(db, secrets, clock);
  const core = new BreachClockCoreService(
    config,
    db,
    clock,
    ledger,
    secrets,
    localStorage,
    azureStorage
  );

  queue.subscribe(async (job) => {
    if (job.jobType === 'SCAN_SOURCE') {
      await core.startAndExecuteScan({
        tenantId: job.tenantId,
        sourceId: job.sourceId,
        actor: job.requestedBy,
      });
    } else if (job.jobType === 'CHECK_EXPOSURE') {
      await core.checkSourceExposure({
        tenantId: job.tenantId,
        sourceId: job.sourceId,
        actor: job.requestedBy,
      });
    }
  });

  if (config.demoMode) {
    await core.seedOrResetDemoEnvironment(false);
  }

  // Periodic background poller when embedWorker=true with overlap guard & DB-persisted checkpoint day
  let pollerTimer: NodeJS.Timeout | null = null;
  let pollerInFlight = false;
  if (config.embedWorker && config.nodeEnv !== 'test') {
    pollerTimer = setInterval(async () => {
      if (pollerInFlight) return;
      pollerInFlight = true;
      try {
        await core.checkAndEmitIncidentReminders();
        const todayUtc = clock.now().toISOString().slice(0, 10);
        const dailyReason = `daily-checkpoint-${todayUtc}`;
        const tenants = await db.query<{ id: string }>(`SELECT id FROM tenants`);
        for (const t of tenants.rows) {
          const exists = await ledger.hasCheckpointWithReason(t.id, dailyReason);
          if (!exists) {
            await ledger.createCheckpoint(t.id, dailyReason);
          }
        }
        if (config.demoMode) {
          const demoSources = await db.query<{ id: string; tenant_id: string }>(
            `SELECT s.id, s.tenant_id FROM sources s
             JOIN tenants t ON t.id = s.tenant_id
             WHERE t.is_demo = TRUE`
          );
          for (const s of demoSources.rows) {
            const source = await core.resolveSourceConfig(s.tenant_id, s.id);
            const adapter = core.getAdapterForKind(source.kind);
            const posture = await adapter.inspectSecurityPosture(source.storageConfig);
            if (posture.configPublic) {
              const openInc = await db.query<{ id: string }>(
                `SELECT id FROM incidents WHERE tenant_id = $1 AND source_id = $2 AND state NOT IN ('CLOSED', 'FALSE_POSITIVE')`,
                [s.tenant_id, s.id]
              );
              if (openInc.rows.length === 0) {
                await core.checkSourceExposure({
                  tenantId: s.tenant_id,
                  sourceId: s.id,
                  actor: 'exposure-poller',
                });
              }
            }
          }
        }
      } catch (err) {
        console.error('[BreachClock Poller]', err instanceof Error ? err.message : 'Transient error');
      } finally {
        pollerInFlight = false;
      }
    }, 12000);
    pollerTimer.unref?.();
  }

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
  }

  const isProd = config.nodeEnv === 'production';
  const frameAncestors = isProd
    ? ["'none'"]
    : [
        "'self'",
        'https://aistudio.google.com',
        'https://*.google.com',
        'https://*.googleusercontent.com',
        'https://*.run.app',
      ];

  app.use(
    helmet({
      frameguard: isProd ? { action: 'sameorigin' } : false,
      crossOriginOpenerPolicy: isProd ? { policy: 'same-origin' } : false,
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: isProd ? ["'self'"] : ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors,
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  /**
   * Resolves a stable client IP key behind reverse proxies (Cloud Run / Ingress).
   * Parses RFC 7239 `Forwarded` header using the rightmost hop added by the trusted
   * proxy when `trustProxy` is active (preventing spoofed leftmost entries), falling
   * back to Express's `trust proxy`-computed `req.ip`.
   */
  const normalizeIpCandidate = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const stripped = value
      .trim()
      .replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
      .replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, '$1');
    return net.isIP(stripped) ? stripped : undefined;
  };

  const extractClientIpKey = (req: Request): string => {
    let rawIp: string | undefined;
    if (config.trustProxy !== false) {
      const forwarded = req.headers.forwarded;
      if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
        const hops = forwarded.split(',');
        const hopIndex =
          typeof config.trustProxy === 'number'
            ? Math.max(0, hops.length - config.trustProxy)
            : 0;
        const hop = hops[hopIndex] ?? '';
        const match = hop.match(/for=(?:"?\[?([^\]";,\s]+)\]?"?)/i);
        if (match?.[1] && !/^unknown$/i.test(match[1])) {
          rawIp = normalizeIpCandidate(match[1]);
        }
      }
      if (!rawIp) {
        const xff = req.headers['x-forwarded-for'];
        if (typeof xff === 'string' && xff.trim().length > 0) {
          const hops = xff.split(',').map((s) => s.trim()).filter(Boolean);
          const hopIndex =
            typeof config.trustProxy === 'number'
              ? Math.max(0, hops.length - config.trustProxy)
              : 0;
          rawIp = normalizeIpCandidate(hops[hopIndex]);
        }
      }
    }
    const candidate =
      rawIp ??
      normalizeIpCandidate(req.ip) ??
      normalizeIpCandidate(req.socket?.remoteAddress) ??
      '127.0.0.1';
    return ipKeyGenerator(candidate);
  };

  const isDev = config.nodeEnv === 'development';

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.nodeEnv === 'test' ? 2000 : isDev ? 1000 : 600,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: extractClientIpKey,
    skip: (req) => req.path === '/health' || req.path === '/public/config',
    message: { error: 'API rate limit exceeded, please retry in a minute.' },
  });
  app.use('/api', apiLimiter);

  const publicLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.nodeEnv === 'test' ? 500 : isDev ? 200 : 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: extractClientIpKey,
    message: { error: 'Too many requests, please retry in a minute.' },
  });

  const uploadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.nodeEnv === 'test' ? 500 : isDev ? 60 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: extractClientIpKey,
    message: { error: 'Upload rate limit exceeded, please retry in a minute.' },
  });

  const requestIntakeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.nodeEnv === 'test' ? 500 : isDev ? 60 : 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: extractClientIpKey,
    message: { error: 'Too many public requests, please retry in a minute.' },
  });

  const loginThrottle = new LoginAttemptThrottle(config.nodeEnv === 'test' ? 5 : 8, 15 * 60 * 1000);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4 },
  });

  const requireAuth = createAuthMiddleware(db, config.jwtSecret, clock, config.corsOrigins);

  const asyncRoute =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      fn(req, res, next).catch(next);
    };

  // --- Public Config (exposes non-sensitive feature flags only) ---
  app.get('/api/public/config', (_req, res) => {
    res.json({
      demoMode: config.demoMode,
      otpProviderConfigured: false,
      cloudProvider: config.cloudProvider,
      malwareScannerStatus: 'HOOK_ONLY_NOT_CONFIGURED',
    });
  });

  // --- Health Check ---
  app.get(
    '/api/health',
    asyncRoute(async (_req, res) => {
      const dbOk = await db.ping();
      res.status(dbOk ? 200 : 503).json({
        status: dbOk ? 'healthy' : 'degraded',
        databaseConnected: dbOk,
        demoMode: config.demoMode,
        cloudProvider: config.cloudProvider,
        serverTimeUtc: clock.now().toISOString(),
      });
    })
  );

  // --- Auth Endpoints ---
  app.post(
    '/api/auth/login',
    publicLimiter,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          email: z.string().email().max(200),
          password: z.string().min(6).max(200),
        })
        .parse(req.body);

      const throttle = loginThrottle.checkBlocked(body.email, clock.now().getTime());
      if (throttle.blocked) {
        res.status(429).json({
          error: `Too many failed login attempts. Please wait ${throttle.retryAfterSec}s before retrying.`,
        });
        return;
      }

      const userRes = await db.query<{
        id: string;
        tenant_id: string;
        email: string;
        password_hash: string;
        role: 'owner' | 'analyst';
        tenant_name: string;
        tenant_slug: string;
        is_demo: boolean;
      }>(
        `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.role,
                t.name AS tenant_name, t.slug AS tenant_slug, t.is_demo
         FROM users u
         JOIN tenants t ON t.id = u.tenant_id
         WHERE LOWER(u.email) = LOWER($1)`,
        [body.email]
      );

      if (userRes.rows.length === 0) {
        // Constant-time mitigation against account enumeration timing oracle
        await bcrypt.compare(body.password, DUMMY_BCRYPT_HASH);
        loginThrottle.recordFailure(body.email, clock.now().getTime());
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const u = userRes.rows[0];
      const ok = await bcrypt.compare(body.password, u.password_hash);
      if (!ok) {
        loginThrottle.recordFailure(body.email, clock.now().getTime());
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      loginThrottle.recordSuccess(body.email);
      const session = await createServerSession(
        db,
        {
          id: u.id,
          tenantId: u.tenant_id,
          email: u.email,
          role: u.role,
          isDemoTenant: Boolean(u.is_demo),
        },
        config.jwtSecret,
        clock
      );

      setSessionCookie(req, res, session.token, session.maxAgeMs, config);
      res.json({
        token: session.token,
        user: {
          id: u.id,
          email: u.email,
          role: u.role,
          tenantId: u.tenant_id,
          tenantName: u.tenant_name,
          tenantSlug: u.tenant_slug,
          isDemoTenant: Boolean(u.is_demo),
        },
      });
    })
  );

  const POLICY_VERSION = '2026-12-20';

  app.post(
    '/api/auth/register',
    publicLimiter,
    asyncRoute(async (req, res) => {
      const parsed = z
        .object({
          businessName: z.string().min(2).max(100),
          email: z.string().email().max(200),
          password: z.string().min(8).max(200),
          acceptedTerms: z.literal(true, {
            message:
              'You must explicitly accept the Terms & Conditions and Privacy Policy to create an account.',
          }),
          policyVersion: z.string().max(32).optional(),
        })
        .safeParse(req.body);

      if (!parsed.success) {
        const firstMsg = parsed.error.issues[0]?.message ?? 'Invalid registration details.';
        res.status(400).json({ error: firstMsg });
        return;
      }
      const body = parsed.data;

      const cleanBusinessName = sanitizePlainText(body.businessName, 100);
      if (cleanBusinessName.length < 2) {
        res.status(400).json({ error: 'Business name must contain at least 2 plain-text characters.' });
        return;
      }

      const normalizedEmail = body.email.trim().toLowerCase();
      const existing = await db.query(`SELECT id FROM users WHERE LOWER(email) = LOWER($1)`, [
        normalizedEmail,
      ]);
      if (existing.rows.length > 0) {
        // Generic message prevents account enumeration
        res.status(409).json({ error: 'Unable to complete registration with the provided details.' });
        return;
      }

      const tenantId = crypto.randomUUID();
      const slug =
        cleanBusinessName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32) +
        '-' +
        tenantId.slice(0, 4);
      const userId = crypto.randomUUID();
      const hash = await bcrypt.hash(body.password, 10);
      const nowIso = clock.now().toISOString();

      await db.withTransaction(async (tx) => {
        await tx.query(
          `INSERT INTO tenants (id, slug, name, is_demo, contact_email, created_at)
           VALUES ($1, $2, $3, FALSE, $4, $5)`,
          [tenantId, slug, cleanBusinessName, normalizedEmail, nowIso]
        );
        await tx.query(
          `INSERT INTO users (id, tenant_id, auth_uid, email, password_hash, role, created_at)
           VALUES ($1, $2, $3, $4, $5, 'owner', $6)`,
          [userId, tenantId, `uid-${userId}`, normalizedEmail, hash, nowIso]
        );
        await ledger.appendEntry({
          tenantId,
          actor: normalizedEmail,
          eventType: 'TENANT_BOOTSTRAPPED',
          payload: {
            tenantSlug: slug,
            syntheticDataOnly: false,
            termsAcceptedAt: nowIso,
            termsVersion: POLICY_VERSION,
            consentMethod: 'explicit_checkbox',
          },
          txOverride: tx,
        });
      });

      const session = await createServerSession(
        db,
        {
          id: userId,
          tenantId,
          email: normalizedEmail,
          role: 'owner',
          isDemoTenant: false,
        },
        config.jwtSecret,
        clock
      );

      setSessionCookie(req, res, session.token, session.maxAgeMs, config);
      res.status(201).json({
        token: session.token,
        user: {
          id: userId,
          email: normalizedEmail,
          role: 'owner',
          tenantId,
          tenantName: cleanBusinessName,
          tenantSlug: slug,
          isDemoTenant: false,
        },
      });
    })
  );

  app.post(
    '/api/auth/logout',
    requireAuth,
    asyncRoute(async (req, res) => {
      if (req.auth?.jti) {
        await revokeServerSession(db, req.auth.jti, clock);
      }
      const secure = shouldUseSecureCookie(req, config);
      res.clearCookie('bc_session', {
        httpOnly: true,
        sameSite: secure ? 'none' : 'lax',
        secure,
        partitioned: secure,
        path: '/',
      });
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncRoute(async (req, res) => {
      const auth = req.auth!;
      const tRes = await db.query<{
        name: string;
        slug: string;
        is_demo: boolean;
        contact_email: string | null;
      }>(`SELECT name, slug, is_demo, contact_email FROM tenants WHERE id = $1`, [auth.tenantId]);
      const t = tRes.rows[0];
      res.json({
        user: {
          id: auth.userId,
          email: auth.email,
          role: auth.role,
          tenantId: auth.tenantId,
          tenantName: t?.name ?? '',
          tenantSlug: t?.slug ?? '',
          contactEmail: t?.contact_email ?? null,
          isDemoTenant: Boolean(t?.is_demo),
        },
        demoMode: config.demoMode,
      });
    })
  );

  // --- Readiness & Tenant Settings ---
  app.get(
    '/api/readiness',
    requireAuth,
    asyncRoute(async (req, res) => {
      const readiness = await core.computeReadinessIndicators(req.auth!.tenantId);
      res.json(readiness);
    })
  );

  app.patch(
    '/api/tenant/settings',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          contactEmail: z.string().email().optional(),
          markRunbookReviewed: z.boolean().optional(),
        })
        .parse(req.body);
      if (body.contactEmail) {
        await db.query(`UPDATE tenants SET contact_email = $2 WHERE id = $1`, [
          req.auth!.tenantId,
          body.contactEmail,
        ]);
      }
      if (body.markRunbookReviewed) {
        await db.query(`UPDATE tenants SET runbook_reviewed_at = $2 WHERE id = $1`, [
          req.auth!.tenantId,
          clock.now().toISOString(),
        ]);
      }
      const readiness = await core.computeReadinessIndicators(req.auth!.tenantId);
      res.json(readiness);
    })
  );

  app.get(
    '/api/benchmark',
    requireAuth,
    asyncRoute(async (_req, res) => {
      res.json(core.getDetectorBenchmarkSummary());
    })
  );

  // --- Sources & File Uploads ---
  app.get(
    '/api/sources',
    requireAuth,
    asyncRoute(async (req, res) => {
      const rows = await db.query(
        `SELECT s.id, s.kind, s.display_name, s.config_ref, s.created_at,
                (SELECT status FROM scan_runs sr WHERE sr.tenant_id = s.tenant_id AND sr.source_id = s.id ORDER BY sr.started_at DESC LIMIT 1) AS last_scan_status,
                (SELECT coverage_pct FROM scan_runs sr WHERE sr.tenant_id = s.tenant_id AND sr.source_id = s.id ORDER BY sr.started_at DESC LIMIT 1) AS last_coverage_pct,
                (SELECT finished_at FROM scan_runs sr WHERE sr.tenant_id = s.tenant_id AND sr.source_id = s.id ORDER BY sr.started_at DESC LIMIT 1) AS last_scanned_at,
                (SELECT warnings_json FROM scan_runs sr WHERE sr.tenant_id = s.tenant_id AND sr.source_id = s.id ORDER BY sr.started_at DESC LIMIT 1) AS last_warnings_json,
                (SELECT COUNT(*)::int FROM assets a WHERE a.tenant_id = s.tenant_id AND a.source_id = s.id) AS asset_count
         FROM sources s
         WHERE s.tenant_id = $1
         ORDER BY s.created_at DESC`,
        [req.auth!.tenantId]
      );
      res.json({ sources: rows.rows });
    })
  );

  app.post(
    '/api/sources',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          kind: z.enum(['azure_blob', 'local_bucket']),
          displayName: z.string().min(2).max(120),
          containerOrBucket: z.string().min(2).max(120),
          connectionString: z.string().optional(),
          accountUrl: z.string().url().optional(),
          sasToken: z.string().optional(),
        })
        .parse(req.body);
      if (body.kind === 'local_bucket' && !config.demoMode) {
        res.status(400).json({ error: 'Simulated local buckets are only available in DEMO_MODE' });
        return;
      }
      if (body.kind === 'azure_blob') {
        assertSafeAzureConfig(body);
      }
      const cleanDisplayName = sanitizePlainText(body.displayName, 120);
      if (cleanDisplayName.length < 2) {
        res.status(400).json({ error: 'Display name must contain at least 2 plain-text characters.' });
        return;
      }
      const created = await core.createSource({
        tenantId: req.auth!.tenantId,
        actor: req.auth!.email,
        kind: body.kind,
        displayName: cleanDisplayName,
        storageConfig: {
          kind: body.kind,
          containerOrBucket:
            body.kind === 'local_bucket'
              ? `t-${req.auth!.tenantId}-${body.containerOrBucket.replace(/[^a-zA-Z0-9._-]/g, '_')}`
              : body.containerOrBucket,
          connectionString: body.connectionString,
          accountUrl: body.accountUrl,
          sasToken: body.sasToken,
        },
      });
      res.status(201).json(created);
    })
  );

  app.post(
    '/api/sources/upload',
    requireAuth,
    uploadLimiter,
    upload.single('file'),
    asyncRoute(async (req, res) => {
      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }
      const check = validateUploadedFile(req.file.originalname, req.file.buffer);
      if (!check.ok || !check.safeFilename) {
        res.status(400).json({ error: check.reason ?? 'Invalid uploaded file' });
        return;
      }
      const tenantId = req.auth!.tenantId;
      const safeFilename = check.safeFilename;
      const vaultBucket = `upload-vault-${tenantId}`;

      const existing = await db.query<{ id: string }>(
        `SELECT id FROM sources WHERE tenant_id = $1 AND kind = 'upload_vault' LIMIT 1`,
        [tenantId]
      );
      let sourceId: string;
      if (existing.rows.length > 0) {
        sourceId = existing.rows[0].id;
      } else {
        const created = await core.createSource({
          tenantId,
          actor: req.auth!.email,
          kind: 'upload_vault',
          displayName: 'Direct File Uploads (CSV / XLSX / DOCX / PDF)',
          storageConfig: {
            kind: 'upload_vault',
            containerOrBucket: vaultBucket,
          },
        });
        sourceId = created.id;
      }
      await localStorage.setPublicAccessForDemo(
        { kind: 'upload_vault', containerOrBucket: vaultBucket },
        false
      );
      const used = (
        await localStorage.listObjects({ kind: 'upload_vault', containerOrBucket: vaultBucket })
      ).reduce((n, o) => n + o.size, 0);
      if (used + req.file.size > 100 * 1024 * 1024) {
        res.status(413).json({ error: 'Upload quota (100 MB per tenant) exceeded' });
        return;
      }
      await localStorage.putObjectBuffer(
        { kind: 'upload_vault', containerOrBucket: vaultBucket },
        safeFilename,
        req.file.buffer
      );
      const scanResult = await core.startAndExecuteScan({
        tenantId,
        sourceId,
        actor: req.auth!.email,
      });
      res.status(201).json({
        sourceId,
        filename: safeFilename,
        scan: scanResult,
      });
    })
  );

  app.post(
    '/api/sources/:id/scan',
    requireAuth,
    asyncRoute(async (req, res) => {
      const scanResult = await core.startAndExecuteScan({
        tenantId: req.auth!.tenantId,
        sourceId: String(req.params.id),
        actor: req.auth!.email,
      });
      res.json(scanResult);
    })
  );

  app.get(
    '/api/scans/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const scanRes = await db.query(
        `SELECT id, source_id, started_at, finished_at, coverage_pct, files_scanned, total_files,
                duration_ms, status, error_message, warnings_json
         FROM scan_runs
         WHERE tenant_id = $1 AND id = $2`,
        [req.auth!.tenantId, String(req.params.id)]
      );
      if (scanRes.rows.length === 0) {
        res.status(404).json({ error: 'Scan run not found' });
        return;
      }
      res.json({ scan: scanRes.rows[0] });
    })
  );

  // --- Data Map Inventory ---
  app.get(
    '/api/inventory',
    requireAuth,
    asyncRoute(async (req, res) => {
      const findingsRes = await db.query(
        `SELECT f.id, f.data_type, f.sensitivity, f.count, f.unique_count, f.location,
                f.masked_sample, f.confidence, f.reason,
                a.path AS asset_path, a.size AS asset_size,
                s.id AS source_id, s.display_name AS source_name, s.kind AS source_kind
         FROM findings f
         JOIN assets a ON a.id = f.asset_id
         JOIN sources s ON s.id = a.source_id
         WHERE f.tenant_id = $1
         ORDER BY
           CASE f.sensitivity
             WHEN 'CRITICAL' THEN 1
             WHEN 'HIGH' THEN 2
             WHEN 'MEDIUM' THEN 3
             ELSE 4
           END,
           f.count DESC`,
        [req.auth!.tenantId]
      );
      const byTypeRes = await db.query<{
        data_type: string;
        sensitivity: string;
        total_records: string;
        file_count: string;
      }>(
        `SELECT data_type, sensitivity, SUM(count)::text AS total_records, COUNT(DISTINCT asset_id)::text AS file_count
         FROM findings
         WHERE tenant_id = $1
         GROUP BY data_type, sensitivity
         ORDER BY SUM(count) DESC`,
        [req.auth!.tenantId]
      );
      res.json({
        summaryByType: byTypeRes.rows.map((r) => ({
          dataType: r.data_type,
          sensitivity: r.sensitivity,
          totalRecords: Number(r.total_records),
          fileCount: Number(r.file_count),
        })),
        findings: findingsRes.rows,
      });
    })
  );

  // --- Exposure Detection ---
  app.get(
    '/api/exposure',
    requireAuth,
    asyncRoute(async (req, res) => {
      const checks = await db.query(
        `SELECT DISTINCT ON (s.id)
           s.id AS source_id, s.display_name AS source_name, s.kind AS source_kind,
           ec.id AS check_id, ec.config_public, ec.public_access_level, ec.sample_url,
           ec.anon_status, ec.anon_length, ec.encryption_at_rest, ec.backups_configured,
           ec.activity_logging, ec.access_principals_json, ec.checked_at
         FROM sources s
         LEFT JOIN exposure_checks ec ON ec.source_id = s.id AND ec.tenant_id = s.tenant_id
         WHERE s.tenant_id = $1
         ORDER BY s.id, ec.checked_at DESC`,
        [req.auth!.tenantId]
      );
      res.json({
        sources: checks.rows.map((r) => ({
          ...r,
          isExposed: Boolean(r.config_public || r.anon_status === 200),
        })),
      });
    })
  );

  app.post(
    '/api/exposure/check',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = z.object({ sourceId: z.string().optional() }).parse(req.body ?? {});
      const tenantId = req.auth!.tenantId;
      const sourceIds: string[] = [];
      if (body.sourceId) {
        sourceIds.push(body.sourceId);
      } else {
        const all = await db.query<{ id: string }>(`SELECT id FROM sources WHERE tenant_id = $1`, [
          tenantId,
        ]);
        sourceIds.push(...all.rows.map((r) => r.id));
      }
      const results = [];
      for (const sid of sourceIds) {
        results.push(
          await core.checkSourceExposure({
            tenantId,
            sourceId: sid,
            actor: req.auth!.email,
          })
        );
      }
      res.json({ results });
    })
  );

  // --- Incidents & 72-Hour Clock ---
  app.get(
    '/api/incidents',
    requireAuth,
    asyncRoute(async (req, res) => {
      const rows = await db.query(
        `SELECT id, source_id, title, state, aware_at, deadline_at, false_positive_reason,
                extension_requested_at, extension_reason, summary_json, reminders_sent_json,
                created_by, created_at
         FROM incidents
         WHERE tenant_id = $1
         ORDER BY created_at DESC`,
        [req.auth!.tenantId]
      );
      res.json({
        serverNowUtc: clock.now().toISOString(),
        incidents: rows.rows,
      });
    })
  );

  app.get(
    '/api/incidents/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const incRes = await db.query(
        `SELECT id, source_id, title, state, aware_at, deadline_at, false_positive_reason,
                extension_requested_at, extension_reason, summary_json, reminders_sent_json,
                created_by, created_at
         FROM incidents
         WHERE tenant_id = $1 AND id = $2`,
        [req.auth!.tenantId, String(req.params.id)]
      );
      if (incRes.rows.length === 0) {
        res.status(404).json({ error: 'Incident not found' });
        return;
      }
      const draftsRes = await db.query(
        `SELECT id, kind, language, body, redaction_proof_json, generation_mode, status, approved_by, approved_at, created_at
         FROM drafts
         WHERE tenant_id = $1 AND incident_id = $2
         ORDER BY created_at DESC`,
        [req.auth!.tenantId, String(req.params.id)]
      );
      res.json({
        serverNowUtc: clock.now().toISOString(),
        incident: incRes.rows[0],
        drafts: draftsRes.rows,
      });
    })
  );

  app.post(
    '/api/incidents/:id/confirm',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          confirmedAwareAtUtc: z.string().optional(),
          reason: z.string().max(300).optional(),
        })
        .parse(req.body ?? {});
      const updated = await core.confirmOrUpdateIncidentClock({
        tenantId: req.auth!.tenantId,
        incidentId: String(req.params.id),
        actor: req.auth!.email,
        confirmedAwareAtUtc: body.confirmedAwareAtUtc,
        reason: body.reason ? sanitizePlainText(body.reason, 300) : undefined,
      });
      res.json(updated);
    })
  );

  app.post(
    '/api/incidents/:id/false-positive',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z.object({ reason: z.string().min(5).max(500) }).parse(req.body);
      const cleanReason = sanitizePlainText(body.reason, 500);
      if (cleanReason.length < 5) {
        res.status(400).json({ error: 'Reason must contain at least 5 plain-text characters.' });
        return;
      }
      await core.markIncidentFalsePositive({
        tenantId: req.auth!.tenantId,
        incidentId: String(req.params.id),
        actor: req.auth!.email,
        reason: cleanReason,
      });
      res.json({ ok: true, state: 'FALSE_POSITIVE' });
    })
  );

  app.post(
    '/api/incidents/:id/extension-request',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z.object({ reason: z.string().min(3).max(500) }).parse(req.body);
      const cleanReason = sanitizePlainText(body.reason, 500);
      if (cleanReason.length < 3) {
        res.status(400).json({ error: 'Reason must contain at least 3 plain-text characters.' });
        return;
      }
      await core.requestBoardExtension({
        tenantId: req.auth!.tenantId,
        incidentId: String(req.params.id),
        actor: req.auth!.email,
        reason: cleanReason,
      });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/incidents/:id/drafts',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          kinds: z
            .array(z.enum(['INITIAL_INTIMATION', 'BOARD_REPORT', 'CUSTOMER_NOTICE']))
            .default(['INITIAL_INTIMATION', 'BOARD_REPORT', 'CUSTOMER_NOTICE']),
          languages: z.array(z.enum(['en', 'te', 'hi'])).default(['en', 'te', 'hi']),
          actionsTaken: z.array(z.string()).optional(),
          rootCause: z.string().nullable().optional(),
          remedialSteps: z.array(z.string()).optional(),
          customerNoticesDispatched: z.string().nullable().optional(),
          operatorNote: z.string().optional(),
        })
        .parse(req.body ?? {});
      const drafts = await core.generateDraftsForIncident({
        tenantId: req.auth!.tenantId,
        incidentId: String(req.params.id),
        actor: req.auth!.email,
        kinds: body.kinds,
        languages: body.languages,
        actionsTaken: body.actionsTaken?.map((a) => sanitizePlainText(a, 240)).filter(Boolean),
        rootCause: body.rootCause ? sanitizePlainText(body.rootCause, 500) : null,
        remedialSteps: body.remedialSteps?.map((s) => sanitizePlainText(s, 240)).filter(Boolean),
        customerNoticesDispatched: body.customerNoticesDispatched
          ? sanitizePlainText(body.customerNoticesDispatched, 200)
          : null,
        operatorNote: body.operatorNote ? sanitizePlainText(body.operatorNote, 400) : undefined,
      });
      res.status(201).json({ drafts });
    })
  );

  app.post(
    '/api/drafts/:id/approve',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          closeIncidentIfComplete: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      const approved = await core.approveDraft({
        tenantId: req.auth!.tenantId,
        draftId: String(req.params.id),
        actor: req.auth!.email,
        closeIncidentIfComplete: body.closeIncidentIfComplete,
      });
      res.json(approved);
    })
  );

  // --- Evidence Ledger ---
  app.get(
    '/api/ledger',
    requireAuth,
    asyncRoute(async (req, res) => {
      const [entries, checkpoints, fingerprint] = await Promise.all([
        ledger.getEntries(req.auth!.tenantId),
        ledger.getCheckpoints(req.auth!.tenantId),
        ledger.getPublicKeyFingerprint(req.auth!.tenantId),
      ]);
      res.json({ entries, checkpoints, publicKeyFingerprint: fingerprint });
    })
  );

  app.get(
    '/api/ledger/verify',
    requireAuth,
    asyncRoute(async (req, res) => {
      const fp =
        typeof req.query.expectedFingerprint === 'string' && req.query.expectedFingerprint.trim()
          ? req.query.expectedFingerprint.trim()
          : undefined;
      const verification = await ledger.verifyTenantChain(req.auth!.tenantId, fp);
      res.json(verification);
    })
  );

  app.post(
    '/api/ledger/checkpoint',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const cp = await ledger.createCheckpoint(req.auth!.tenantId, 'manual-owner-checkpoint');
      res.status(201).json({ checkpoint: cp });
    })
  );

  app.get(
    '/api/ledger/export',
    requireAuth,
    asyncRoute(async (req, res) => {
      const tRes = await db.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [
        req.auth!.tenantId,
      ]);
      const pack = await ledger.exportEvidencePack(
        req.auth!.tenantId,
        tRes.rows[0]?.name ?? req.auth!.tenantId
      );
      res.json(pack);
    })
  );

  // --- Data-Principal Requests (Demo-only until real OTP provider is configured) ---
  app.post(
    '/api/requests',
    requestIntakeLimiter,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          tenantSlug: z.string().min(2).max(80),
          requesterName: z.string().min(2).max(80),
          identifierValue: z.string().min(5).max(160),
          kind: z.enum(['ACCESS', 'ERASURE']),
          otpConfirmed: z.boolean(),
        })
        .parse(req.body);
      if (!config.demoMode) {
        res.status(501).json({
          error: 'Identity verification (OTP) provider is not configured on this server',
        });
        return;
      }
      const cleanName = sanitizePlainText(body.requesterName, 80);
      if (cleanName.length < 2) {
        res.status(400).json({ error: 'Requester name must contain at least 2 plain-text characters.' });
        return;
      }
      const created = await core.submitDataPrincipalRequest({
        ...body,
        requesterName: cleanName,
      });
      res.status(201).json(created);
    })
  );

  app.get(
    '/api/requests',
    requireAuth,
    asyncRoute(async (req, res) => {
      const rows = await db.query(
        `SELECT id, requester_name, identifier_type, requester_identifier_masked,
                identity_verified, kind, state, retention_checked, due_at, receipt_json, created_at
         FROM requests
         WHERE tenant_id = $1
         ORDER BY created_at DESC`,
        [req.auth!.tenantId]
      );
      res.json({ requests: rows.rows });
    })
  );

  app.post(
    '/api/requests/:id/fulfill',
    requireAuth,
    requireOwnerRole,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          retentionChecked: z.boolean().default(false),
        })
        .parse(req.body ?? {});
      const receipt = await core.fulfillDataPrincipalRequest({
        tenantId: req.auth!.tenantId,
        requestId: String(req.params.id),
        actor: req.auth!.email,
        retentionChecked: body.retentionChecked,
      });
      res.json({ receipt });
    })
  );

  // --- Demo Mode Controls (Strictly Demo Mode AND Demo Tenant ONLY) ---
  const requireDemoTenant = (req: Request, res: Response, next: NextFunction): void => {
    if (!config.demoMode) {
      res.status(403).json({ error: 'DEMO_MODE is disabled on this server' });
      return;
    }
    if (!req.auth?.isDemoTenant) {
      res.status(403).json({ error: 'Demo actions are strictly restricted to the synthetic demo tenant' });
      return;
    }
    next();
  };

  app.post(
    '/api/demo/simulate-leak',
    requireAuth,
    requireOwnerRole,
    requireDemoTenant,
    asyncRoute(async (req, res) => {
      const tenantId = req.auth!.tenantId;
      const srcRes = await db.query<{ id: string }>(
        `SELECT id FROM sources WHERE tenant_id = $1 AND kind = 'local_bucket' ORDER BY created_at ASC LIMIT 1`,
        [tenantId]
      );
      if (srcRes.rows.length === 0) {
        res.status(404).json({ error: 'Demo storage container not found' });
        return;
      }
      const source = await core.resolveSourceConfig(tenantId, srcRes.rows[0].id);
      await localStorage.setPublicAccessForDemo(source.storageConfig, true);
      await ledger.appendEntry({
        tenantId,
        actor: req.auth!.email,
        eventType: 'DEMO_LEAK_SIMULATED',
        payload: {
          sourceId: source.id,
          containerOrBucket: source.storageConfig.containerOrBucket,
          publicAccessFlippedTo: 'blob (public-read)',
          syntheticDemoOnly: true,
        },
      });
      const exposure = await core.checkSourceExposure({
        tenantId,
        sourceId: source.id,
        actor: req.auth!.email,
        autoRaiseIncident: true,
      });
      res.json({ simulated: true, exposure });
    })
  );

  app.post(
    '/api/demo/remediate-leak',
    requireAuth,
    requireOwnerRole,
    requireDemoTenant,
    asyncRoute(async (req, res) => {
      const tenantId = req.auth!.tenantId;
      const srcRes = await db.query<{ id: string }>(
        `SELECT id FROM sources WHERE tenant_id = $1 AND kind = 'local_bucket' ORDER BY created_at ASC LIMIT 1`,
        [tenantId]
      );
      if (srcRes.rows.length === 0) {
        res.status(404).json({ error: 'Demo storage container not found' });
        return;
      }
      const source = await core.resolveSourceConfig(tenantId, srcRes.rows[0].id);
      await localStorage.setPublicAccessForDemo(source.storageConfig, false);
      const exposure = await core.checkSourceExposure({
        tenantId,
        sourceId: source.id,
        actor: req.auth!.email,
        autoRaiseIncident: false,
      });
      res.json({ remediated: true, exposure });
    })
  );

  app.post(
    '/api/demo/tamper-ledger',
    requireAuth,
    requireOwnerRole,
    requireDemoTenant,
    asyncRoute(async (req, res) => {
      const tenantId = req.auth!.tenantId;
      const target = await db.query<{ seq: number }>(
        `SELECT seq FROM ledger_entries WHERE tenant_id = $1 ORDER BY seq ASC OFFSET 1 LIMIT 1`,
        [tenantId]
      );
      const targetSeq = target.rows[0]?.seq ?? 1;
      await db.query(
        `UPDATE ledger_entries
         SET payload = jsonb_set(payload, '{tamperedByJudgeDemo}', 'true'::jsonb, true)
         WHERE tenant_id = $1 AND seq = $2`,
        [tenantId, targetSeq]
      );
      res.json({ tamperedSeq: Number(targetSeq) });
    })
  );

  app.post(
    '/api/demo/reset',
    requireAuth,
    requireOwnerRole,
    requireDemoTenant,
    asyncRoute(async (_req, res) => {
      const seeded = await core.seedOrResetDemoEnvironment(true);
      res.json({ reset: true, ...seeded });
    })
  );

  // --- PII-Scrubbing Error Handler ---
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'Validation failed',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
    if (err instanceof multer.MulterError) {
      const code = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(code).json({
        error:
          err.code === 'LIMIT_FILE_SIZE'
            ? 'Uploaded file exceeds the 10 MB limit.'
            : 'Invalid multipart upload request.',
      });
      return;
    }
    const rawMessage = err instanceof Error ? err.message : 'Internal server error';
    const piiGuard = containsRawPii(rawMessage);
    const safeMessage = piiGuard.hasPii
      ? 'Request rejected due to sensitive data policy violation'
      : rawMessage;
    const status = /not found/i.test(safeMessage)
      ? 404
      : /RETENTION_CHECK_REQUIRED|required|Invalid|already fulfilled|future|ssrf|allowlist|archive|OOXML/i.test(
            safeMessage
          )
        ? 400
        : 500;
    if (status === 500) {
      console.error('Unhandled API error:', err instanceof Error ? err.stack : err);
    }
    res.status(status).json({ error: status === 500 ? 'Internal server error' : safeMessage });
  });

  return {
    app,
    config,
    clock,
    db,
    localStorage,
    ledger,
    core,
    queue,
    stop: async () => {
      if (pollerTimer) clearInterval(pollerTimer);
      await localStorage.stopHttpServer();
      await db.close();
    },
  };
}
