import fs from 'node:fs';
import {
  verifyEvidencePack,
  type EvidencePack,
  type LedgerVerificationResult,
} from '../ledger/index.ts';

export function verifyEvidencePackFile(
  filePath: string,
  options?: { expectedPublicKeyPem?: string; expectedPublicKeyFingerprint?: string }
): LedgerVerificationResult {
  const raw = fs.readFileSync(filePath, 'utf8');
  const pack = JSON.parse(raw) as EvidencePack;
  return verifyEvidencePack(pack, options);
}

export { verifyEvidencePack };
