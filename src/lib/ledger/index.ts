import crypto from 'node:crypto';
import { containsRawPii } from '../detectors/index.ts';

export const GENESIS_PREV_HASH = '0'.repeat(64);
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX128_RE = /^[0-9a-f]{128}$/;

export type LedgerEventType =
  | 'TENANT_BOOTSTRAPPED'
  | 'SOURCE_CONNECTED'
  | 'SCAN_STARTED'
  | 'SCAN_COMPLETED'
  | 'SCAN_FAILED'
  | 'EXPOSURE_CHECKED'
  | 'INCIDENT_RAISED'
  | 'INCIDENT_CONFIRMED_AWARE'
  | 'INCIDENT_EXTENSION_REQUESTED'
  | 'INCIDENT_MARKED_FALSE_POSITIVE'
  | 'INCIDENT_REMINDER_SENT'
  | 'INCIDENT_CLOSED'
  | 'DRAFT_CREATED'
  | 'DRAFT_APPROVED'
  | 'DATA_REQUEST_RECEIVED'
  | 'DATA_REQUEST_FULFILLED'
  | 'DEMO_LEAK_SIMULATED'
  | 'DEMO_RESET';

export interface LedgerEntry {
  tenant_id: string;
  seq: number;
  ts: string;
  actor: string;
  event_type: LedgerEventType | string;
  payload: Record<string, unknown>;
  payload_hash: string;
  prev_hash: string;
  entry_hash: string;
}

export interface LedgerCheckpoint {
  id?: string;
  tenant_id: string;
  seq: number;
  entry_hash: string;
  signature: string;
  public_key: string;
  created_at: string;
  reason?: string;
}

export interface EvidencePack {
  schemaVersion: 'BC1-PACK-1.0';
  exportedAt: string;
  tenantId: string;
  tenantName: string;
  disclaimer: string;
  publicKey: string;
  publicKeyFingerprint?: string;
  entries: LedgerEntry[];
  checkpoints: LedgerCheckpoint[];
}

export interface LedgerVerificationOptions {
  expectedTenantId?: string;
  expectedPublicKeyPem?: string;
  expectedPublicKeyFingerprint?: string;
}

export interface LedgerVerificationResult {
  valid: boolean;
  entriesVerified: number;
  checkpointsVerified: number;
  hasSignedCheckpoints: boolean;
  trustAnchorVerified: boolean;
  keyFingerprints: string[];
  latestSeq: number;
  latestEntryHash: string | null;
  failedAtSeq?: number;
  failureCode?:
    | 'MALFORMED_ENTRY'
    | 'MALFORMED_PACK'
    | 'TENANT_ID_MISMATCH'
    | 'SEQUENCE_GAP'
    | 'PREV_HASH_MISMATCH'
    | 'PAYLOAD_HASH_MISMATCH'
    | 'ENTRY_HASH_MISMATCH'
    | 'INVALID_HASH_FORMAT'
    | 'INVALID_TIMESTAMP'
    | 'CHECKPOINT_SEQ_MISSING'
    | 'CHECKPOINT_HASH_MISMATCH'
    | 'CHECKPOINT_SIGNATURE_INVALID'
    | 'CHECKPOINT_KEY_MISMATCH'
    | 'TRUST_ANCHOR_MISMATCH';
  reason?: string;
  warnings: string[];
}

/**
 * Deterministic canonical JSON serializer: recursively sorts object keys, normalizes -0 to 0,
 * omits undefined object properties, and rejects NaN/Infinity/unsupported types.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Non-finite numbers are not allowed in canonical JSON');
    }
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalJson(item)));
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sortedKeys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const props = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${props.join(',')}}`;
  }
  throw new Error(`Unsupported type in canonicalJson: ${typeof value}`);
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computePublicKeyFingerprint(publicKeyPem: string): string {
  return sha256Hex(publicKeyPem.trim());
}

export function computePayloadHash(payload: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(payload));
}

export function computeEntryHash(
  seq: number,
  prevHash: string,
  payloadHash: string,
  ts: string
): string {
  return sha256Hex(`BC1|${seq}|${prevHash}|${payloadHash}|${ts}`);
}

/**
 * Asserts that a ledger payload contains zero raw unmasked PII before hashing or writing.
 */
export function assertNoRawPiiInPayload(payload: Record<string, unknown>): void {
  const serialized = canonicalJson(payload);
  const check = containsRawPii(serialized);
  if (check.hasPii) {
    throw new Error(
      `SECURITY_VIOLATION: Raw PII (${check.matchedTypes.join(', ')}) rejected from evidence ledger payload`
    );
  }
}

export function buildNextLedgerEntry(params: {
  tenantId: string;
  seq: number;
  prevHash: string;
  ts: string;
  actor: string;
  eventType: LedgerEventType | string;
  payload: Record<string, unknown>;
}): LedgerEntry {
  assertNoRawPiiInPayload(params.payload);
  const payload_hash = computePayloadHash(params.payload);
  const entry_hash = computeEntryHash(params.seq, params.prevHash, payload_hash, params.ts);
  return {
    tenant_id: params.tenantId,
    seq: params.seq,
    ts: params.ts,
    actor: params.actor,
    event_type: params.eventType,
    payload: params.payload,
    payload_hash,
    prev_hash: params.prevHash,
    entry_hash,
  };
}

export interface Ed25519KeyPairPem {
  publicKeyPem: string;
  privateKeyPem: string;
}

export function generateEd25519KeyPair(): Ed25519KeyPairPem {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

export function buildCheckpointMessage(tenantId: string, seq: number, entryHash: string): Buffer {
  return Buffer.from(`BC1-CHECKPOINT|${tenantId}|${seq}|${entryHash}`, 'utf8');
}

export function signLedgerCheckpoint(params: {
  tenantId: string;
  seq: number;
  entryHash: string;
  privateKeyPem: string;
  publicKeyPem: string;
  createdAt?: string;
  reason?: string;
}): LedgerCheckpoint {
  const msg = buildCheckpointMessage(params.tenantId, params.seq, params.entryHash);
  const sig = crypto.sign(null, msg, params.privateKeyPem).toString('hex');
  return {
    tenant_id: params.tenantId,
    seq: params.seq,
    entry_hash: params.entryHash,
    signature: sig,
    public_key: params.publicKeyPem,
    created_at: params.createdAt ?? new Date().toISOString(),
    reason: params.reason,
  };
}

export function verifyCheckpointSignature(checkpoint: LedgerCheckpoint): boolean {
  try {
    if (!HEX128_RE.test(checkpoint.signature)) return false;
    if (!HEX64_RE.test(checkpoint.entry_hash)) return false;
    const msg = buildCheckpointMessage(checkpoint.tenant_id, checkpoint.seq, checkpoint.entry_hash);
    const sigBuf = Buffer.from(checkpoint.signature, 'hex');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, msg, checkpoint.public_key, sigBuf);
  } catch {
    return false;
  }
}

/**
 * Standalone, side-effect-free verifier for a tenant's ledger entries and Ed25519 signed checkpoints.
 * Supports optional external trust-anchor verification (pinned public key PEM or SHA-256 fingerprint).
 */
export function verifyLedgerChain(
  entries: LedgerEntry[],
  checkpoints: LedgerCheckpoint[] = [],
  trustedPublicKeyPem?: string,
  options?: LedgerVerificationOptions
): LedgerVerificationResult {
  const warnings: string[] = [];
  const keyFpSet = new Set<string>();
  const normalizedExpectedFp = options?.expectedPublicKeyFingerprint
    ? options.expectedPublicKeyFingerprint.trim().toLowerCase()
    : undefined;
  const expectedKeyPem = options?.expectedPublicKeyPem ?? trustedPublicKeyPem;

  if (!Array.isArray(entries) || !Array.isArray(checkpoints)) {
    return {
      valid: false,
      entriesVerified: 0,
      checkpointsVerified: 0,
      hasSignedCheckpoints: false,
      trustAnchorVerified: false,
      keyFingerprints: [],
      latestSeq: 0,
      latestEntryHash: null,
      failureCode: 'MALFORMED_ENTRY',
      reason: 'Entries and checkpoints must be arrays',
      warnings,
    };
  }

  let inferredTenantId = options?.expectedTenantId;
  let expectedPrevHash = GENESIS_PREV_HASH;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.tenant_id !== 'string' ||
      !entry.tenant_id ||
      typeof entry.seq !== 'number' ||
      !Number.isInteger(entry.seq) ||
      typeof entry.ts !== 'string' ||
      typeof entry.prev_hash !== 'string' ||
      typeof entry.payload_hash !== 'string' ||
      typeof entry.entry_hash !== 'string' ||
      !entry.payload ||
      typeof entry.payload !== 'object' ||
      Array.isArray(entry.payload)
    ) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry && typeof entry.seq === 'number' ? entry.seq : i + 1,
        failureCode: 'MALFORMED_ENTRY',
        reason: `Malformed ledger entry structure at index ${i}`,
        warnings,
      };
    }

    if (!inferredTenantId) {
      inferredTenantId = entry.tenant_id;
    } else if (entry.tenant_id !== inferredTenantId) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'TENANT_ID_MISMATCH',
        reason: `Cross-tenant entry detected at seq ${entry.seq}`,
        warnings,
      };
    }

    const expectedSeq = i + 1;
    if (entry.seq !== expectedSeq) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'SEQUENCE_GAP',
        reason: `Expected seq ${expectedSeq} but found seq ${entry.seq} (gap, deletion, duplicate, or replay detected)`,
        warnings,
      };
    }

    if (!HEX64_RE.test(entry.prev_hash) || !HEX64_RE.test(entry.payload_hash) || !HEX64_RE.test(entry.entry_hash)) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'INVALID_HASH_FORMAT',
        reason: `Entry #${entry.seq} contains non-hex or wrong-length SHA-256 hash`,
        warnings,
      };
    }

    if (Number.isNaN(Date.parse(entry.ts))) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'INVALID_TIMESTAMP',
        reason: `Entry #${entry.seq} has an invalid ISO timestamp`,
        warnings,
      };
    }

    if (entry.prev_hash !== expectedPrevHash) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'PREV_HASH_MISMATCH',
        reason: `Broken hash link at seq ${entry.seq}: prev_hash does not match prior entry_hash`,
        warnings,
      };
    }

    let recomputedPayloadHash: string;
    try {
      recomputedPayloadHash = computePayloadHash(entry.payload);
    } catch {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'MALFORMED_ENTRY',
        reason: `Payload at seq ${entry.seq} could not be serialized to canonical JSON`,
        warnings,
      };
    }

    if (recomputedPayloadHash !== entry.payload_hash) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'PAYLOAD_HASH_MISMATCH',
        reason: `Payload tampered at seq ${entry.seq}: recomputed SHA-256(canonical_json(payload))=${recomputedPayloadHash.slice(0, 12)}... != stored ${entry.payload_hash.slice(0, 12)}...`,
        warnings,
      };
    }

    const recomputedEntryHash = computeEntryHash(
      entry.seq,
      entry.prev_hash,
      entry.payload_hash,
      entry.ts
    );
    if (recomputedEntryHash !== entry.entry_hash) {
      return {
        valid: false,
        entriesVerified: i,
        checkpointsVerified: 0,
        hasSignedCheckpoints: false,
        trustAnchorVerified: false,
        keyFingerprints: [],
        latestSeq: i,
        latestEntryHash: i > 0 ? entries[i - 1].entry_hash : null,
        failedAtSeq: entry.seq,
        failureCode: 'ENTRY_HASH_MISMATCH',
        reason: `Entry metadata tampered at seq ${entry.seq}: recomputed BC1 entry_hash=${recomputedEntryHash.slice(0, 12)}... != stored ${entry.entry_hash.slice(0, 12)}...`,
        warnings,
      };
    }

    expectedPrevHash = entry.entry_hash;
  }

  let cpVerified = 0;
  const entryBySeq = new Map(entries.map((e) => [e.seq, e]));
  const latestHash = entries.length > 0 ? entries[entries.length - 1].entry_hash : null;

  for (const cp of checkpoints) {
    if (
      !cp ||
      typeof cp !== 'object' ||
      typeof cp.tenant_id !== 'string' ||
      typeof cp.seq !== 'number' ||
      !Number.isInteger(cp.seq) ||
      typeof cp.entry_hash !== 'string' ||
      typeof cp.signature !== 'string' ||
      typeof cp.public_key !== 'string'
    ) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: checkpoints.length > 0,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failureCode: 'MALFORMED_ENTRY',
        reason: 'Malformed checkpoint structure',
        warnings,
      };
    }

    if (inferredTenantId && cp.tenant_id !== inferredTenantId) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'TENANT_ID_MISMATCH',
        reason: `Checkpoint at seq ${cp.seq} belongs to a different tenant`,
        warnings,
      };
    }

    const target = entryBySeq.get(cp.seq);
    if (!target) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'CHECKPOINT_SEQ_MISSING',
        reason: `Checkpoint references missing seq ${cp.seq} (tail truncation detected)`,
        warnings,
      };
    }
    if (target.entry_hash !== cp.entry_hash) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'CHECKPOINT_HASH_MISMATCH',
        reason: `Checkpoint hash mismatch at seq ${cp.seq}: chain rewritten after signing`,
        warnings,
      };
    }

    const fp = computePublicKeyFingerprint(cp.public_key);
    keyFpSet.add(fp);

    if (expectedKeyPem && cp.public_key.trim() !== expectedKeyPem.trim()) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'CHECKPOINT_KEY_MISMATCH',
        reason: `Checkpoint at seq ${cp.seq} was signed by an untrusted public key`,
        warnings,
      };
    }
    if (normalizedExpectedFp && fp !== normalizedExpectedFp) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'TRUST_ANCHOR_MISMATCH',
        reason: `Checkpoint at seq ${cp.seq} signing key fingerprint ${fp.slice(0, 12)}... does not match expected external trust anchor ${normalizedExpectedFp.slice(0, 12)}...`,
        warnings,
      };
    }
    if (!verifyCheckpointSignature(cp)) {
      return {
        valid: false,
        entriesVerified: entries.length,
        checkpointsVerified: cpVerified,
        hasSignedCheckpoints: true,
        trustAnchorVerified: false,
        keyFingerprints: Array.from(keyFpSet),
        latestSeq: entries.length,
        latestEntryHash: latestHash,
        failedAtSeq: cp.seq,
        failureCode: 'CHECKPOINT_SIGNATURE_INVALID',
        reason: `Invalid Ed25519 signature on checkpoint at seq ${cp.seq}`,
        warnings,
      };
    }
    cpVerified += 1;
  }

  const hasSignedCheckpoints = cpVerified > 0;
  const trustAnchorProvided = Boolean(normalizedExpectedFp || options?.expectedPublicKeyPem);
  const trustAnchorVerified = trustAnchorProvided && hasSignedCheckpoints;

  if (!hasSignedCheckpoints) {
    warnings.push(
      'No signed checkpoints present: only internal hash-chain consistency was verified. Trailing deletions or full rewrites cannot be detected.'
    );
  }
  if (!trustAnchorProvided) {
    warnings.push(
      'No external trust-anchor public key fingerprint supplied: compare the signing key fingerprint against an out-of-band record to prevent full chain rewrite spoofing.'
    );
  }

  return {
    valid: true,
    entriesVerified: entries.length,
    checkpointsVerified: cpVerified,
    hasSignedCheckpoints,
    trustAnchorVerified,
    keyFingerprints: Array.from(keyFpSet),
    latestSeq: entries.length,
    latestEntryHash: latestHash,
    warnings,
  };
}

export function verifyEvidencePack(
  pack: EvidencePack,
  options?: { expectedPublicKeyPem?: string; expectedPublicKeyFingerprint?: string }
): LedgerVerificationResult {
  if (!pack || typeof pack !== 'object' || pack.schemaVersion !== 'BC1-PACK-1.0' || !pack.publicKey) {
    return {
      valid: false,
      entriesVerified: 0,
      checkpointsVerified: 0,
      hasSignedCheckpoints: false,
      trustAnchorVerified: false,
      keyFingerprints: [],
      latestSeq: 0,
      latestEntryHash: null,
      failureCode: 'MALFORMED_PACK',
      reason: 'Evidence pack must be a valid BC1-PACK-1.0 object with publicKey',
      warnings: [],
    };
  }

  const packFp = computePublicKeyFingerprint(pack.publicKey);
  if (
    options?.expectedPublicKeyFingerprint &&
    packFp !== options.expectedPublicKeyFingerprint.trim().toLowerCase()
  ) {
    return {
      valid: false,
      entriesVerified: 0,
      checkpointsVerified: 0,
      hasSignedCheckpoints: false,
      trustAnchorVerified: false,
      keyFingerprints: [packFp],
      latestSeq: 0,
      latestEntryHash: null,
      failureCode: 'TRUST_ANCHOR_MISMATCH',
      reason: `Evidence pack public key fingerprint ${packFp.slice(0, 12)}... does not match expected external trust anchor`,
      warnings: [],
    };
  }

  return verifyLedgerChain(pack.entries, pack.checkpoints, options?.expectedPublicKeyPem ?? pack.publicKey, {
    expectedTenantId: pack.tenantId,
    expectedPublicKeyPem: options?.expectedPublicKeyPem,
    expectedPublicKeyFingerprint: options?.expectedPublicKeyFingerprint,
  });
}
