import { describe, expect, it } from 'vitest';
import {
  buildNextLedgerEntry,
  canonicalJson,
  computePublicKeyFingerprint,
  generateEd25519KeyPair,
  GENESIS_PREV_HASH,
  signLedgerCheckpoint,
  verifyEvidencePack,
  verifyLedgerChain,
  type EvidencePack,
  type LedgerEntry,
} from '../src/lib/ledger/index.ts';

function buildChain(tenantId: string, count: number): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let prevHash = GENESIS_PREV_HASH;
  for (let i = 1; i <= count; i++) {
    const e = buildNextLedgerEntry({
      tenantId,
      seq: i,
      prevHash,
      ts: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      actor: 'tester@example.invalid',
      eventType: 'SCAN_COMPLETED',
      payload: { run: i, findings: i * 2 },
    });
    entries.push(e);
    prevHash = e.entry_hash;
  }
  return entries;
}

describe('Tamper-Evident Ed25519 Evidence Ledger', () => {
  it('canonicalJson sorts keys, normalizes -0 to 0, and rejects NaN/Infinity', () => {
    expect(canonicalJson({ b: -0, a: [1, undefined, 2] })).toBe('{"a":[1,null,2],"b":0}');
    expect(() => canonicalJson({ bad: Number.NaN })).toThrow(/Non-finite/);
    expect(() => canonicalJson({ bad: Number.POSITIVE_INFINITY })).toThrow(/Non-finite/);
  });

  it('rejects raw PII inside ledger payloads', () => {
    expect(() =>
      buildNextLedgerEntry({
        tenantId: 't1',
        seq: 1,
        prevHash: GENESIS_PREV_HASH,
        ts: '2026-01-01T00:00:00.000Z',
        actor: 'a',
        eventType: 'SCAN_COMPLETED',
        payload: { leakedEmail: 'victim@example.com' },
      })
    ).toThrow(/SECURITY_VIOLATION/);
  });

  it('warns when zero signed checkpoints are present or no external trust anchor is supplied', () => {
    const entries = buildChain('t1', 3);
    const res = verifyLedgerChain(entries, []);
    expect(res.valid).toBe(true);
    expect(res.hasSignedCheckpoints).toBe(false);
    expect(res.trustAnchorVerified).toBe(false);
    expect(res.warnings.length).toBe(2);
  });

  it('detects tampering, deletions, duplicates, cross-tenant entries, bad hex, and bad timestamps', () => {
    const keys = generateEd25519KeyPair();
    const entries = buildChain('tenant-a', 4);
    const cp = signLedgerCheckpoint({
      tenantId: 'tenant-a',
      seq: 4,
      entryHash: entries[3].entry_hash,
      privateKeyPem: keys.privateKeyPem,
      publicKeyPem: keys.publicKeyPem,
    });
    const fp = computePublicKeyFingerprint(keys.publicKeyPem);

    const ok = verifyLedgerChain(entries, [cp], keys.publicKeyPem, {
      expectedTenantId: 'tenant-a',
      expectedPublicKeyFingerprint: fp,
    });
    expect(ok.valid).toBe(true);
    expect(ok.trustAnchorVerified).toBe(true);
    expect(ok.warnings).toHaveLength(0);

    // Payload tamper
    const tampered = structuredClone(entries);
    tampered[1].payload.findings = 999;
    expect(verifyLedgerChain(tampered, [cp], keys.publicKeyPem).failureCode).toBe(
      'PAYLOAD_HASH_MISMATCH'
    );

    // Tail truncation caught by checkpoint
    expect(verifyLedgerChain(entries.slice(0, 3), [cp], keys.publicKeyPem).failureCode).toBe(
      'CHECKPOINT_SEQ_MISSING'
    );

    // Duplicate seq
    const dup = [entries[0], entries[0], entries[1]];
    expect(verifyLedgerChain(dup, []).failureCode).toBe('SEQUENCE_GAP');

    // Cross-tenant entry
    const cross = structuredClone(entries);
    cross[2].tenant_id = 'tenant-b';
    expect(verifyLedgerChain(cross, []).failureCode).toBe('TENANT_ID_MISMATCH');

    // Invalid hex hash
    const badHex = structuredClone(entries);
    badHex[0].entry_hash = 'ZZZZ' + badHex[0].entry_hash.slice(4);
    expect(verifyLedgerChain(badHex, []).failureCode).toBe('INVALID_HASH_FORMAT');

    // Invalid timestamp
    const badTs = structuredClone(entries);
    badTs[0].ts = 'not-a-timestamp';
    expect(verifyLedgerChain(badTs, []).failureCode).toBe('INVALID_TIMESTAMP');
  });

  it('rejects evidence packs whose signing key does not match the pinned external trust anchor', () => {
    const realKeys = generateEd25519KeyPair();
    const attackerKeys = generateEd25519KeyPair();
    const entries = buildChain('tenant-a', 2);
    const forgedCp = signLedgerCheckpoint({
      tenantId: 'tenant-a',
      seq: 2,
      entryHash: entries[1].entry_hash,
      privateKeyPem: attackerKeys.privateKeyPem,
      publicKeyPem: attackerKeys.publicKeyPem,
    });
    const pack: EvidencePack = {
      schemaVersion: 'BC1-PACK-1.0',
      exportedAt: '2026-01-01T00:10:00.000Z',
      tenantId: 'tenant-a',
      tenantName: 'Tenant A',
      disclaimer: 'Test pack',
      publicKey: attackerKeys.publicKeyPem,
      entries,
      checkpoints: [forgedCp],
    };
    const realFp = computePublicKeyFingerprint(realKeys.publicKeyPem);
    const res = verifyEvidencePack(pack, { expectedPublicKeyFingerprint: realFp });
    expect(res.valid).toBe(false);
    expect(res.failureCode).toBe('TRUST_ANCHOR_MISMATCH');
  });
});
