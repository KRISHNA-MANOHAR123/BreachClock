import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export type QueryResultRow = Record<string, unknown>;

export interface DbQueryClient {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[]; rowCount: number }>;
}

export interface DatabaseAdapter extends DbQueryClient {
  withTransaction<T>(fn: (tx: DbQueryClient) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.queue;
    this.queue = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

class PgPoolDatabaseAdapter implements DatabaseAdapter {
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 15 });
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> {
    const res = await this.pool.query<T>(sql, params);
    return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
  }

  async withTransaction<T>(fn: (tx: DbQueryClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txClient: DbQueryClient = {
        query: async <R extends QueryResultRow = QueryResultRow>(
          sql: string,
          params: unknown[] = []
        ) => {
          const r = await client.query<R>(sql, params);
          return { rows: r.rows, rowCount: r.rowCount ?? r.rows.length };
        },
      };
      const out = await fn(txClient);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteDatabaseAdapter implements DatabaseAdapter {
  private db: PGlite;
  private mutex = new AsyncMutex();

  constructor(dataDir?: string) {
    if (dataDir && dataDir !== 'memory://') {
      fs.mkdirSync(path.dirname(dataDir), { recursive: true });
      this.db = new PGlite(dataDir);
    } else {
      this.db = new PGlite();
    }
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> {
    return this.mutex.runExclusive(async () => {
      const res = await this.db.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    });
  }

  async withTransaction<T>(fn: (tx: DbQueryClient) => Promise<T>): Promise<T> {
    return this.mutex.runExclusive(async () => {
      await this.db.query('BEGIN');
      try {
        const txClient: DbQueryClient = {
          query: async <R extends QueryResultRow = QueryResultRow>(
            sql: string,
            params: unknown[] = []
          ) => {
            const r = await this.db.query<R>(sql, params);
            return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
          },
        };
        const out = await fn(txClient);
        await this.db.query('COMMIT');
        return out;
      } catch (err) {
        await this.db.query('ROLLBACK');
        throw err;
      }
    });
  }

  async ping(): Promise<boolean> {
    try {
      await this.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.mutex.runExclusive(async () => {
      await this.db.close();
    });
  }
}

export function createDatabaseAdapter(databaseUrl: string): DatabaseAdapter {
  if (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://')) {
    return new PgPoolDatabaseAdapter(databaseUrl);
  }
  if (databaseUrl === 'memory://' || databaseUrl === 'pglite://memory') {
    return new PGliteDatabaseAdapter('memory://');
  }
  const dir = databaseUrl.replace(/^pglite:\/\//, '');
  return new PGliteDatabaseAdapter(path.resolve(process.cwd(), dir));
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  contact_email TEXT,
  runbook_reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  auth_uid TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'analyst')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  jti_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS secrets_vault (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  config_ref TEXT NOT NULL,
  version TEXT NOT NULL,
  iv_hex TEXT NOT NULL,
  auth_tag_hex TEXT NOT NULL,
  ciphertext_hex TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, config_ref)
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  display_name TEXT NOT NULL,
  config_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  coverage_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  files_scanned INTEGER NOT NULL DEFAULT 0,
  total_files INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  error_message TEXT,
  warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  size BIGINT NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, source_id, path)
);

CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scan_run_id TEXT NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  data_type TEXT NOT NULL,
  sensitivity TEXT NOT NULL,
  count INTEGER NOT NULL,
  unique_count INTEGER NOT NULL,
  location TEXT NOT NULL,
  masked_sample TEXT NOT NULL,
  confidence TEXT NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exposure_checks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  config_public BOOLEAN NOT NULL,
  public_access_level TEXT NOT NULL,
  sample_url TEXT,
  anon_status INTEGER,
  anon_length BIGINT,
  encryption_at_rest BOOLEAN NOT NULL DEFAULT TRUE,
  backups_configured BOOLEAN NOT NULL DEFAULT FALSE,
  activity_logging BOOLEAN NOT NULL DEFAULT FALSE,
  access_principals_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  checked_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  aware_at TIMESTAMPTZ NOT NULL,
  deadline_at TIMESTAMPTZ NOT NULL,
  false_positive_reason TEXT,
  extension_requested_at TIMESTAMPTZ,
  extension_reason TEXT,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  reminders_sent_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  language TEXT NOT NULL,
  body TEXT NOT NULL,
  redaction_proof_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  generation_mode TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'APPROVED')),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  requester_name TEXT NOT NULL,
  identifier_type TEXT NOT NULL,
  requester_identifier_masked TEXT NOT NULL,
  requester_lookup_hash TEXT NOT NULL,
  identity_verified BOOLEAN NOT NULL DEFAULT FALSE,
  kind TEXT NOT NULL CHECK (kind IN ('ACCESS', 'ERASURE')),
  state TEXT NOT NULL CHECK (state IN ('RECEIVED', 'IN_REVIEW', 'COMPLETED', 'REJECTED')),
  retention_checked BOOLEAN NOT NULL DEFAULT FALSE,
  due_at TIMESTAMPTZ NOT NULL,
  receipt_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_head (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  last_seq INTEGER NOT NULL,
  last_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  UNIQUE (tenant_id, seq)
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  entry_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  public_key TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_findings_tenant_scan ON findings(tenant_id, scan_run_id);
CREATE INDEX IF NOT EXISTS idx_exposure_tenant_source ON exposure_checks(tenant_id, source_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_tenant ON incidents(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drafts_tenant_incident ON drafts(tenant_id, incident_id);
CREATE INDEX IF NOT EXISTS idx_requests_tenant ON requests(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_tenant_seq ON ledger_entries(tenant_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_checkpoints_tenant_seq ON checkpoints(tenant_id, seq ASC);
`;

export async function initializeSchema(db: DatabaseAdapter): Promise<void> {
  const statements = SCHEMA_SQL.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await db.query(stmt);
  }
}
