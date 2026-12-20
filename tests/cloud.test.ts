import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import {
  assertSafeAzureConfig,
  assertSafeExternalUrl,
  decryptEnvelopeAesGcm,
  encryptEnvelopeAesGcm,
  eraseMatchingRecordsFromBuffer,
  extractFileContent,
  isPrivateOrReservedIp,
  LocalSimulatedObjectStorage,
  performAnonymousFetchProof,
} from '../src/lib/cloud/index.ts';

describe('Crypto Envelope, SSRF Guards, Extractors & Local Storage', () => {
  const keyHex = 'a'.repeat(64);

  it('encrypts/decrypts AES-256-GCM envelopes and rejects wrong AAD or malformed fields', () => {
    const env = encryptEnvelopeAesGcm('secret-payload', keyHex, 'tenant-1|row-1', 'k1');
    expect(env.keyId).toBe('k1');
    expect(decryptEnvelopeAesGcm(env, keyHex, 'tenant-1|row-1')).toBe('secret-payload');
    expect(() => decryptEnvelopeAesGcm(env, keyHex, 'tenant-2|row-1')).toThrow();
    expect(() => encryptEnvelopeAesGcm('x', 'short', 'ctx')).toThrow(/64 valid hex/);
    expect(() =>
      decryptEnvelopeAesGcm({ ...env, ivHex: 'zz' }, keyHex, 'tenant-1|row-1')
    ).toThrow(/IV format/);
    expect(() =>
      decryptEnvelopeAesGcm({ ...env, authTagHex: '1234' }, keyHex, 'tenant-1|row-1')
    ).toThrow(/authTag format/);
    expect(() =>
      decryptEnvelopeAesGcm({ ...env, ciphertextHex: 'abc' }, keyHex, 'tenant-1|row-1')
    ).toThrow(/ciphertext format/);
  });

  it('blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses', async () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '224.0.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ]) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} blocked`).toBe(true);
    }
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    await expect(assertSafeExternalUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://127.0.0.1/secret')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://[::ffff:127.0.0.1]/secret')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://user:pass@example.com/')).rejects.toThrow();

    const blockedProof = await performAnonymousFetchProof('http://169.254.169.254/latest/meta-data');
    expect(blockedProof.attempted).toBe(false);
    expect(blockedProof.blockedReason).toBeTruthy();
  });

  it('validates Azure configs rejecting duplicate keys, custom endpoints, SAS, and traversal', () => {
    expect(() =>
      assertSafeAzureConfig({
        containerOrBucket: '../escape',
        accountUrl: 'https://validacct.blob.core.windows.net',
      })
    ).toThrow();
    expect(() =>
      assertSafeAzureConfig({
        containerOrBucket: 'backups',
        connectionString:
          'DefaultEndpointsProtocol=https;AccountName=validacct;QueueEndpoint=https://evil.example',
      })
    ).toThrow(/QueueEndpoint/i);
    expect(() =>
      assertSafeAzureConfig({
        containerOrBucket: 'backups',
        connectionString:
          'DefaultEndpointsProtocol=https;AccountName=validacct;AccountName=otheracct',
      })
    ).toThrow(/duplicate/i);
    expect(() =>
      assertSafeAzureConfig({
        containerOrBucket: 'backups',
        connectionString:
          'DefaultEndpointsProtocol=https;AccountName=validacct;SharedAccessSignature=sv=1',
      })
    ).toThrow(/SharedAccessSignature/i);
    expect(() =>
      assertSafeAzureConfig({
        containerOrBucket: 'backups',
        accountUrl: 'https://validacct.blob.core.windows.net',
      })
    ).not.toThrow();
  });

  it('returns 400 on malformed percent-encoding instead of crashing LocalSimulatedObjectStorage', async () => {
    const store = new LocalSimulatedObjectStorage();
    const port = await store.startHttpServer(0);
    try {
      const badResp = await fetch(`http://127.0.0.1:${port}/buckets/%E0%A4%A/file.csv`);
      expect(badResp.status).toBe(400);

      const travResp = await fetch(`http://127.0.0.1:${port}/buckets/demo/..%2Fsecret.csv`);
      expect(travResp.status).toBe(400);

      // Server remains healthy after bad requests
      await store.putObjectBuffer({ kind: 'local_bucket', containerOrBucket: 'demo' }, 'ok.csv', Buffer.from('a,b\n1,2'));
      await store.setPublicAccessForDemo({ kind: 'local_bucket', containerOrBucket: 'demo' }, true);
      const okResp = await fetch(`http://127.0.0.1:${port}/buckets/demo/ok.csv`);
      expect(okResp.status).toBe(200);
    } finally {
      await store.stopHttpServer();
    }
  });

  it('rejects ZIP path traversal, excess entries, compression bombs, and XML DTD/ENTITY payloads', () => {
    // DTD/XXE in DOCX
    const dtdZip = new AdmZip();
    dtdZip.addFile(
      'word/document.xml',
      Buffer.from('<!DOCTYPE foo [<!ENTITY xxe "boom">]><w:document><w:p><w:t>&xxe;</w:t></w:p></w:document>')
    );
    expect(() => extractFileContent('evil.docx', dtdZip.toBuffer())).toThrow(/DTD|entity/i);

    // Path traversal entry (patch raw ZIP headers because adm-zip addFile normalizes ../ on write)
    const travZip = new AdmZip();
    travZip.addFile('XX/escape.xml', Buffer.from('<root/>'));
    const travBuf = Buffer.from(travZip.toBuffer());
    const needle = Buffer.from('XX/escape.xml');
    const replacement = Buffer.from('../escape.xml');
    let idx = travBuf.indexOf(needle);
    while (idx !== -1) {
      replacement.copy(travBuf, idx);
      idx = travBuf.indexOf(needle, idx + replacement.length);
    }
    expect(() => extractFileContent('evil.docx', travBuf)).toThrow(/unsafe entry path/i);

    // Too many entries
    const manyZip = new AdmZip();
    for (let i = 0; i < 205; i++) {
      manyZip.addFile(`f${i}.txt`, Buffer.from('a'));
    }
    expect(() => extractFileContent('many.xlsx', manyZip.toBuffer())).toThrow(/entry count/i);

    // Highly compressible zip bomb entry (>100:1 ratio over 64KB)
    const bombZip = new AdmZip();
    bombZip.addFile('word/document.xml', Buffer.alloc(2 * 1024 * 1024, 'A'));
    expect(() => extractFileContent('bomb.docx', bombZip.toBuffer())).toThrow(/compression ratio/i);
  });

  it('reports honest warnings for compressed PDFs and unsupported binary erasure', () => {
    const flatePdf = Buffer.from('%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\nxyz\nendstream');
    const extracted = extractFileContent('scan.pdf', flatePdf);
    expect(extracted.extractionStatus).toBe('unsupported');
    expect(extracted.warnings.length).toBeGreaterThan(0);

    const xlsxErase = eraseMatchingRecordsFromBuffer({
      filename: 'customers.xlsx',
      buffer: Buffer.from('placeholder'),
      targetDedupHash: 'abc',
      tenantSalt: 'salt',
    });
    expect(xlsxErase.supported).toBe(false);
    expect(xlsxErase.warning).toMatch(/manual removal/i);
  });
});
