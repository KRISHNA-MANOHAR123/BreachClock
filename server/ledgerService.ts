import crypto from 'node:crypto';
import type { SecretsManager } from '../src/lib/cloud/index.ts';
import {
  buildNextLedgerEntry,
  computePublicKeyFingerprint,
  generateEd25519KeyPair,
  GENESIS_PREV_HASH,
  signLedgerCheckpoint,
  verifyLedgerChain,
  type Ed25519KeyPairPem,
  type EvidencePack,
  type LedgerCheckpoint,
  type LedgerEntry,
  type LedgerEventType,
  type LedgerVerificationResult,
} from '../src/lib/ledger/index.ts';
import type { ClockProvider } from './config.ts';
import type { DatabaseAdapter, DbQueryClient } from './db.ts';

const SIGNING_KEY_REF = 'ledger-ed25519-signing-keypair';

export class LedgerService {
  private db: DatabaseAdapter;
  private secrets: SecretsManager;
  private clock: ClockProvider;

  constructor(db: DatabaseAdapter, secrets: SecretsManager, clock: ClockProvider) {
    this.db = db;
    this.secrets = secrets;
    this.clock = clock;
  }

  async getSigningKeysIfExists(tenantId: string): Promise<Ed25519KeyPairPem | null> {
    const existing = await this.secrets.getSecret(tenantId, SIGNING_KEY_REF);
    if (!existing) return null;
    return JSON.parse(existing) as Ed25519KeyPairPem;
  }

  async getOrCreateSigningKeys(tenantId: string): Promise<Ed25519KeyPairPem> {
    const existing = await this.getSigningKeysIfExists(tenantId);
    if (existing) return existing;
    const generated = generateEd25519KeyPair();
    await this.secrets.putSecret(tenantId, SIGNING_KEY_REF, JSON.stringify(generated));
    return generated;
  }

  async getPublicKeyFingerprint(tenantId: string): Promise<string | null> {
    const keys = await this.getSigningKeysIfExists(tenantId);
    if (!keys) return null;
    return computePublicKeyFingerprint(keys.publicKeyPem);
  }

  /**
   * Appends a hash-chained BC1 entry inside a server-enforced database transaction
   * locking the tenant's ledger_head row (SELECT ... FOR UPDATE).
   */
  async appendEntry(params: {
    tenantId: string;
    actor: string;
    eventType: LedgerEventType | string;
    payload: Record<string, unknown>;
    txOverride?: DbQueryClient;
  }): Promise<LedgerEntry> {
    const executeInTx = async (tx: DbQueryClient): Promise<LedgerEntry> => {
      await tx.query(
        `INSERT INTO ledger_head (tenant_id, last_seq, last_hash)
         VALUES ($1, 0, $2)
         ON CONFLICT (tenant_id) DO NOTHING`,
        [params.tenantId, GENESIS_PREV_HASH]
      );
      const headRes = await tx.query<{ last_seq: number; last_hash: string }>(
        `SELECT last_seq, last_hash FROM ledger_head WHERE tenant_id = $1 FOR UPDATE`,
        [params.tenantId]
      );
      const head = headRes.rows[0];
      const nextSeq = Number(head.last_seq) + 1;
      const prevHash = head.last_hash;
      const ts = this.clock.now().toISOString();

      const entry = buildNextLedgerEntry({
        tenantId: params.tenantId,
        seq: nextSeq,
        prevHash,
        ts,
        actor: params.actor,
        eventType: params.eventType,
        payload: params.payload,
      });

      await tx.query(
        `INSERT INTO ledger_entries
         (tenant_id, seq, ts, actor, event_type, payload, payload_hash, prev_hash, entry_hash)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
        [
          entry.tenant_id,
          entry.seq,
          entry.ts,
          entry.actor,
          entry.event_type,
          JSON.stringify(entry.payload),
          entry.payload_hash,
          entry.prev_hash,
          entry.entry_hash,
        ]
      );

      await tx.query(
        `UPDATE ledger_head SET last_seq = $2, last_hash = $3 WHERE tenant_id = $1`,
        [params.tenantId, entry.seq, entry.entry_hash]
      );

      return entry;
    };

    if (params.txOverride) {
      return executeInTx(params.txOverride);
    }
    return this.db.withTransaction(executeInTx);
  }

  /** Creates a signed checkpoint atomically inside a transaction with FOR UPDATE lock on ledger_head. */
  async createCheckpoint(tenantId: string, reason: string = 'manual'): Promise<LedgerCheckpoint | null> {
    const keys = await this.getOrCreateSigningKeys(tenantId);
    return this.db.withTransaction(async (tx) => {
      const headRes = await tx.query<{ last_seq: number; last_hash: string }>(
        `SELECT last_seq, last_hash FROM ledger_head WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
      );
      if (headRes.rows.length === 0 || Number(headRes.rows[0].last_seq) === 0) {
        return null;
      }
      const seq = Number(headRes.rows[0].last_seq);
      const entryHash = headRes.rows[0].last_hash;

      // Avoid duplicate checkpoint on identical seq + hash + reason
      const existingCp = await tx.query<{
        id: string;
        tenant_id: string;
        seq: number;
        entry_hash: string;
        signature: string;
        public_key: string;
        reason: string | null;
        created_at: string;
      }>(
        `SELECT id, tenant_id, seq, entry_hash, signature, public_key, reason, created_at
         FROM checkpoints
         WHERE tenant_id = $1 AND seq = $2 AND entry_hash = $3 AND COALESCE(reason, '') = $4
         LIMIT 1`,
        [tenantId, seq, entryHash, reason]
      );
      if (existingCp.rows.length > 0) {
        const r = existingCp.rows[0];
        return {
          id: r.id,
          tenant_id: r.tenant_id,
          seq: Number(r.seq),
          entry_hash: r.entry_hash,
          signature: r.signature,
          public_key: r.public_key,
          reason: r.reason ?? undefined,
          created_at: r.created_at,
        };
      }

      const cp = signLedgerCheckpoint({
        tenantId,
        seq,
        entryHash,
        privateKeyPem: keys.privateKeyPem,
        publicKeyPem: keys.publicKeyPem,
        createdAt: this.clock.now().toISOString(),
        reason,
      });
      const id = crypto.randomUUID();
      await tx.query(
        `INSERT INTO checkpoints (id, tenant_id, seq, entry_hash, signature, public_key, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, tenantId, cp.seq, cp.entry_hash, cp.signature, cp.public_key, reason, cp.created_at]
      );
      return { ...cp, id };
    });
  }

  async getEntries(tenantId: string): Promise<LedgerEntry[]> {
    const res = await this.db.query<{
      tenant_id: string;
      seq: number;
      ts: string;
      actor: string;
      event_type: string;
      payload: Record<string, unknown> | string;
      payload_hash: string;
      prev_hash: string;
      entry_hash: string;
    }>(
      `SELECT tenant_id, seq, ts, actor, event_type, payload, payload_hash, prev_hash, entry_hash
       FROM ledger_entries
       WHERE tenant_id = $1
       ORDER BY seq ASC`,
      [tenantId]
    );
    return res.rows.map((r) => ({
      tenant_id: r.tenant_id,
      seq: Number(r.seq),
      ts: r.ts,
      actor: r.actor,
      event_type: r.event_type,
      payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
      payload_hash: r.payload_hash,
      prev_hash: r.prev_hash,
      entry_hash: r.entry_hash,
    }));
  }

  async getCheckpoints(tenantId: string): Promise<LedgerCheckpoint[]> {
    const res = await this.db.query<{
      id: string;
      tenant_id: string;
      seq: number;
      entry_hash: string;
      signature: string;
      public_key: string;
      reason: string | null;
      created_at: string;
    }>(
      `SELECT id, tenant_id, seq, entry_hash, signature, public_key, reason, created_at
       FROM checkpoints
       WHERE tenant_id = $1
       ORDER BY seq ASC`,
      [tenantId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      seq: Number(r.seq),
      entry_hash: r.entry_hash,
      signature: r.signature,
      public_key: r.public_key,
      reason: r.reason ?? undefined,
      created_at: r.created_at,
    }));
  }

  async hasCheckpointWithReason(tenantId: string, reason: string): Promise<boolean> {
    const res = await this.db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM checkpoints WHERE tenant_id = $1 AND reason = $2`,
      [tenantId, reason]
    );
    return Number(res.rows[0]?.cnt ?? 0) > 0;
  }

  /**
   * Verifies tenant chain without silently generating new signing keys if keys are missing.
   */
  async verifyTenantChain(
    tenantId: string,
    expectedPublicKeyFingerprint?: string
  ): Promise<LedgerVerificationResult> {
    const [entries, checkpoints, keys] = await Promise.all([
      this.getEntries(tenantId),
      this.getCheckpoints(tenantId),
      this.getSigningKeysIfExists(tenantId),
    ]);
    if (!keys && checkpoints.length > 0) {
      return {
        valid: false,
        entriesVerified: 0,
        checkpointsVerified: 0,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: entries.length,
        latestEntryHash: entries.length > 0 ? entries[entries.length - 1].entry_hash : null,
        failureCode: 'CHECKPOINT_KEY_MISMATCH',
        reason: 'Tenant ledger signing key is missing from vault; cannot verify signed checkpoints',
        warnings: [],
      };
    }
    return verifyLedgerChain(entries, checkpoints, keys?.publicKeyPem, {
      expectedTenantId: tenantId,
      expectedPublicKeyFingerprint,
    });
  }

  async exportEvidencePack(tenantId: string, tenantName: string): Promise<EvidencePack> {
    const entries = await this.getEntries(tenantId);
    let checkpoints = await this.getCheckpoints(tenantId);
    if (
      entries.length > 0 &&
      !checkpoints.some((cp) => cp.seq === entries[entries.length - 1].seq)
    ) {
      await this.createCheckpoint(tenantId, 'evidence-pack-export');
      checkpoints = await this.getCheckpoints(tenantId);
    }
    const keys = await this.getOrCreateSigningKeys(tenantId);
    return {
      schemaVersion: 'BC1-PACK-1.0',
      exportedAt: this.clock.now().toISOString(),
      tenantId,
      tenantName,
      disclaimer:
        'Tamper-evident BC1 hash-chained evidence pack with Ed25519 signed checkpoints. Any post-hoc edit breaks SHA-256 hash linkage or Ed25519 signature verification. Not a blockchain and not legal advice.',
      publicKey: keys.publicKeyPem,
      publicKeyFingerprint: computePublicKeyFingerprint(keys.publicKeyPem),
      entries,
      checkpoints,
    };
  }
}
