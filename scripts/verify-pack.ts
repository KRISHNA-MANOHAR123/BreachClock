import { verifyEvidencePackFile } from '../src/lib/verify/index.ts';

const args = process.argv.slice(2);
const filePath = args.find((a) => !a.startsWith('--'));
const fpIdx = args.indexOf('--fingerprint');
const expectedPublicKeyFingerprint = fpIdx !== -1 ? args[fpIdx + 1] : undefined;

if (!filePath) {
  console.error('Usage: npm run verify-pack -- <path-to-evidence-pack.json> [--fingerprint <sha256-hex>]');
  process.exit(2);
}

const result = verifyEvidencePackFile(filePath, { expectedPublicKeyFingerprint });
console.log(JSON.stringify(result, null, 2));
process.exit(result.valid ? 0 : 1);
