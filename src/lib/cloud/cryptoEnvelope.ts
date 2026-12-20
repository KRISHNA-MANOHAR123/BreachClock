import crypto from 'node:crypto';

export interface EncryptedEnvelope {
  version: 'v1';
  keyId?: string;
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
}

const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;
const IV_HEX_RE = /^[0-9a-fA-F]{24}$/;
const TAG_HEX_RE = /^[0-9a-fA-F]{32}$/;
const HEX_EVEN_RE = /^(?:[0-9a-fA-F]{2})*$/;

function parseMasterKeyHex(masterKeyHex: string): Buffer {
  if (typeof masterKeyHex !== 'string' || !KEY_HEX_RE.test(masterKeyHex)) {
    throw new Error('MASTER_ENCRYPTION_KEY_HEX must be strictly 64 valid hexadecimal characters (32 bytes)');
  }
  return Buffer.from(masterKeyHex, 'hex');
}

/**
 * AES-256-GCM envelope encryption binding ciphertext to its database row via AAD (tenant_id + record_id + version).
 */
export function encryptEnvelopeAesGcm(
  plaintext: string,
  masterKeyHex: string,
  aadContext: string,
  keyId?: string
): EncryptedEnvelope {
  const key = parseMasterKeyHex(masterKeyHex);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`v1|${aadContext}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: 'v1',
    ...(keyId ? { keyId } : {}),
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextHex: encrypted.toString('hex'),
  };
}

export function decryptEnvelopeAesGcm(
  envelope: EncryptedEnvelope,
  masterKeyHex: string,
  aadContext: string
): string {
  if (!envelope || envelope.version !== 'v1') {
    throw new Error(`Unsupported encryption envelope version: ${envelope?.version}`);
  }
  const key = parseMasterKeyHex(masterKeyHex);
  if (!IV_HEX_RE.test(envelope.ivHex)) {
    throw new Error('Invalid encryption envelope IV format (expected 12 bytes / 24 hex chars)');
  }
  if (!TAG_HEX_RE.test(envelope.authTagHex)) {
    throw new Error('Invalid encryption envelope authTag format (expected 16 bytes / 32 hex chars)');
  }
  if (typeof envelope.ciphertextHex !== 'string' || !HEX_EVEN_RE.test(envelope.ciphertextHex)) {
    throw new Error('Invalid encryption envelope ciphertext format');
  }
  const iv = Buffer.from(envelope.ivHex, 'hex');
  const authTag = Buffer.from(envelope.authTagHex, 'hex');
  const ciphertext = Buffer.from(envelope.ciphertextHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(`v1|${aadContext}`, 'utf8'));
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
