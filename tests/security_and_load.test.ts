import crypto from 'node:crypto';
import type http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBreachClockApp, type BreachClockRuntime } from '../server/app.ts';
import { sanitizePlainText, validateUploadedFile } from '../server/security.ts';

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/bc_session=([^;]+)/);
  return match ? `bc_session=${match[1]}` : '';
}

describe('Upload & Input Security Unit Tests', () => {
  it('sanitizes HTML tags, scripts, null bytes, and control characters while keeping Unicode', () => {
    expect(sanitizePlainText('<script>alert(1)</script>Priya Salon\0\u0007', 100)).toBe(
      'alert(1)Priya Salon'
    );
    expect(sanitizePlainText('<b></b>', 100)).toBe('');
    expect(sanitizePlainText('హైదరాబాద్ క్లినిక్', 100)).toBe('హైదరాబాద్ క్లినిక్');
    expect(sanitizePlainText('दिल्ली डेटा', 100)).toBe('दिल्ली डेटा');
  });

  it('accepts legitimate CSV, PDF, and XLSX container signatures', () => {
    expect(validateUploadedFile('customers.csv', Buffer.from('name,email\nA,a@example.in')).ok).toBe(true);
    expect(validateUploadedFile('report.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n')).ok).toBe(true);
    expect(
      validateUploadedFile('sheet.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])).ok
    ).toBe(true);
  });

  it('blocks disallowed extensions, double extensions, disguised executables, fake containers, and XSS/XXE text', () => {
    expect(validateUploadedFile('evil.svg', Buffer.from('<svg onload=alert(1)>')).ok).toBe(false);
    expect(validateUploadedFile('evil.html', Buffer.from('<h1>x</h1>')).ok).toBe(false);
    expect(validateUploadedFile('list.csv.exe', Buffer.from('MZ\x90\x00')).ok).toBe(false);
    expect(validateUploadedFile('fake.pdf', Buffer.from('MZ\x90\x00fake')).ok).toBe(false);
    expect(validateUploadedFile('fake.xlsx', Buffer.from('not-a-zip')).ok).toBe(false);
    expect(validateUploadedFile('shebang.txt', Buffer.from('#!/bin/sh\nrm -rf /')).ok).toBe(false);
    expect(validateUploadedFile('elf.csv', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00])).ok).toBe(false);
    expect(validateUploadedFile('null.csv', Buffer.from('a,b\x00c,d')).ok).toBe(false);
    expect(validateUploadedFile('xss.txt', Buffer.from('<script>alert(1)</script>')).ok).toBe(false);
    expect(validateUploadedFile('svg.txt', Buffer.from('<svg onload=alert(1)></svg>')).ok).toBe(false);
    expect(
      validateUploadedFile('xxe.txt', Buffer.from('<!ENTITY xxe SYSTEM "file:///etc/passwd">')).ok
    ).toBe(false);
  });
});

describe('Live 20-Member Concurrent Load & Full Security Audit', () => {
  let runtime: BreachClockRuntime;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    runtime = await createBreachClockApp({
      nodeEnv: 'test',
      databaseUrl: 'pglite://memory',
      demoMode: true,
      embedWorker: false,
      port: 0,
      demoObjectPort: 0,
      jwtSecret: crypto.randomBytes(32).toString('hex'),
      masterEncryptionKeyHex: crypto.randomBytes(32).toString('hex'),
      dedupPepper: crypto.randomBytes(32).toString('hex'),
      corsOrigins: ['http://127.0.0.1'],
    });
    await new Promise<void>((resolve) => {
      server = runtime.app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (runtime) await runtime.stop();
  });

  it('exposes honest public config flags and rejects unauthenticated access on all private endpoints', async () => {
    const cfgRes = await fetch(`${baseUrl}/api/public/config`);
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as Record<string, unknown>;
    expect(cfg.malwareScannerStatus).toBe('HOOK_ONLY_NOT_CONFIGURED');
    expect(cfg.otpProviderConfigured).toBe(false);
    expect(cfg).not.toHaveProperty('jwtSecret');
    expect(cfg).not.toHaveProperty('masterEncryptionKeyHex');

    const privatePaths = [
      '/api/auth/me',
      '/api/readiness',
      '/api/benchmark',
      '/api/sources',
      '/api/inventory',
      '/api/exposure',
      '/api/incidents',
      '/api/ledger',
      '/api/ledger/verify',
      '/api/ledger/export',
      '/api/requests',
    ];
    for (const p of privatePaths) {
      const r = await fetch(`${baseUrl}${p}`);
      expect(r.status, `Expected 401 on unauthenticated ${p}`).toBe(401);
    }
  });

  it('runs 20 simultaneous isolated member tenants through registration, upload, inventory, IDOR, CSRF, XSS, SQLi, and ledger verification', async () => {
    const COUNT = 20;
    const t0 = Date.now();

    // 1. Register 20 isolated tenants concurrently
    const members = await Promise.all(
      Array.from({ length: COUNT }, async (_, i) => {
        const email = `member-${i}@loadtest-${crypto.randomBytes(3).toString('hex')}.in`;
        const res = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BreachClock' },
          body: JSON.stringify({
            businessName: `<b>LoadTest</b> Tenant ${i + 1}`,
            email,
            password: `StrongPass!${i}`,
            acceptedTerms: true,
          }),
        });
        expect(res.status).toBe(201);
        const cookie = extractSessionCookie(res);
        expect(cookie.startsWith('bc_session=')).toBe(true);
        const setCookie = res.headers.get('set-cookie') ?? '';
        expect(setCookie.toLowerCase()).toContain('httponly');

        const data = (await res.json()) as {
          token: string;
          user: { tenantId: string; tenantName: string; email: string };
        };
        // Verify HTML tag stripped on server before persistence
        expect(data.user.tenantName).toBe(`LoadTest Tenant ${i + 1}`);
        return { index: i, cookie, ...data.user };
      })
    );
    const registerMs = Date.now() - t0;

    // 2. Verify all 20 tenantIds are globally distinct
    const uniqueTenants = new Set(members.map((m) => m.tenantId));
    expect(uniqueTenants.size).toBe(COUNT);

    // 2b. Verify explicit consent enforcement: missing or false acceptedTerms must return 400
    const noConsentRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BreachClock' },
      body: JSON.stringify({
        businessName: 'No Consent Biz',
        email: 'noconsent@example.in',
        password: 'ValidPassword123!',
      }),
    });
    expect(noConsentRes.status).toBe(400);

    const falseConsentRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BreachClock' },
      body: JSON.stringify({
        businessName: 'False Consent Biz',
        email: 'falseconsent@example.in',
        password: 'ValidPassword123!',
        acceptedTerms: false,
      }),
    });
    expect(falseConsentRes.status).toBe(400);

    // Verify timestamped consent proof was recorded in member 0's immutable ledger
    const m0Ledger = await fetch(`${baseUrl}/api/ledger`, {
      headers: { Cookie: members[0].cookie },
    });
    expect(m0Ledger.status).toBe(200);
    const m0LedgerData = (await m0Ledger.json()) as {
      entries: Array<{ event_type: string; payload: Record<string, unknown> }>;
    };
    const bootstrapEntry = m0LedgerData.entries.find((e) => e.event_type === 'TENANT_BOOTSTRAPPED');
    expect(bootstrapEntry?.payload.consentMethod).toBe('explicit_checkbox');
    expect(bootstrapEntry?.payload.termsVersion).toBe('2026-12-20');
    expect(typeof bootstrapEntry?.payload.termsAcceptedAt).toBe('string');

    // 3. Reject script-only business name
    const xssBizRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BreachClock' },
      body: JSON.stringify({
        businessName: '<script></script>',
        email: 'empty-xss@example.in',
        password: 'ValidPassword123!',
        acceptedTerms: true,
      }),
    });
    expect(xssBizRes.status).toBe(400);

    // 4. All 20 members concurrently upload a valid synthetic CSV with unique markers
    const tUpload = Date.now();
    const uploads = await Promise.all(
      members.map(async (m) => {
        const markerEmail = `synthetic.user${m.index}@tenant${m.index}.example.in`;
        const csv = `name,email,phone\nTest Customer ${m.index},${markerEmail},+9198765${String(10000 + m.index)}\n`;
        const form = new FormData();
        form.append('file', new Blob([csv], { type: 'text/csv' }), `records-${m.index}.csv`);
        const res = await fetch(`${baseUrl}/api/sources/upload`, {
          method: 'POST',
          headers: { Cookie: m.cookie, 'X-Requested-With': 'BreachClock' },
          body: form,
        });
        expect(res.status, `Member ${m.index} upload failed`).toBe(201);
        const body = (await res.json()) as { sourceId: string; scan: { filesScanned: number } };
        return { member: m, sourceId: body.sourceId, markerEmail };
      })
    );
    const uploadMs = Date.now() - tUpload;

    // 5. All 20 members concurrently check their own inventory (zero raw PII + zero cross-tenant leakage)
    await Promise.all(
      uploads.map(async (u) => {
        const res = await fetch(`${baseUrl}/api/inventory`, {
          headers: { Cookie: u.member.cookie },
        });
        expect(res.status).toBe(200);
        const rawText = await res.text();
        expect(rawText).not.toContain(u.markerEmail);
        // Must not leak neighboring tenant's file path
        const nextIdx = (u.member.index + 1) % COUNT;
        expect(rawText).not.toContain(`records-${nextIdx}.csv`);
      })
    );

    // 6. Full 20-pair cross-tenant IDOR probe matrix
    const idorResults = await Promise.all(
      uploads.map(async (u) => {
        const target = uploads[(u.member.index + 1) % COUNT];
        const scanCross = await fetch(`${baseUrl}/api/sources/${target.sourceId}/scan`, {
          method: 'POST',
          headers: { Cookie: u.member.cookie, 'X-Requested-With': 'BreachClock' },
        });
        const exposureCross = await fetch(`${baseUrl}/api/exposure/check`, {
          method: 'POST',
          headers: {
            Cookie: u.member.cookie,
            'Content-Type': 'application/json',
            'X-Requested-With': 'BreachClock',
          },
          body: JSON.stringify({ sourceId: target.sourceId }),
        });
        return { scanStatus: scanCross.status, exposureStatus: exposureCross.status };
      })
    );
    for (const r of idorResults) {
      expect([403, 404]).toContain(r.scanStatus);
      expect([403, 404]).toContain(r.exposureStatus);
    }

    // 7. CSRF protection probe (cookie-auth POST without X-Requested-With or Origin)
    const csrfRes = await fetch(`${baseUrl}/api/ledger/checkpoint`, {
      method: 'POST',
      headers: { Cookie: members[0].cookie },
    });
    expect(csrfRes.status).toBe(403);

    // 8. Malicious upload probes through live HTTP multipart endpoint
    const badUploads = [
      { name: 'payload.svg', content: '<svg onload=alert(1)></svg>', type: 'image/svg+xml' },
      { name: 'fake.pdf', content: 'MZ\x90\x00evil', type: 'application/pdf' },
      { name: 'double.csv.exe', content: 'MZ\x90\x00evil', type: 'application/octet-stream' },
      { name: 'xxe.txt', content: '<!ENTITY xxe SYSTEM "file:///etc/passwd">', type: 'text/plain' },
      { name: 'xss.txt', content: '<script>fetch("https://evil.example")</script>', type: 'text/plain' },
      { name: 'fake.xlsx', content: 'not-a-zip-archive', type: 'application/octet-stream' },
    ];
    for (const b of badUploads) {
      const form = new FormData();
      form.append('file', new Blob([b.content], { type: b.type }), b.name);
      const r = await fetch(`${baseUrl}/api/sources/upload`, {
        method: 'POST',
        headers: { Cookie: members[0].cookie, 'X-Requested-With': 'BreachClock' },
        body: form,
      });
      expect(r.status, `Expected 400 rejecting ${b.name}`).toBe(400);
    }

    // 9. SQL injection probe
    const sqliLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BreachClock' },
      body: JSON.stringify({ email: "' OR 1=1 --@example.in", password: 'password123' }),
    });
    expect([400, 401]).toContain(sqliLogin.status);

    // 10. Verify all 20 members' Ed25519 hash-chained ledgers simultaneously
    const verifications = await Promise.all(
      members.map(async (m) => {
        const res = await fetch(`${baseUrl}/api/ledger/verify`, {
          headers: { Cookie: m.cookie },
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { valid: boolean; entriesVerified: number };
      })
    );
    for (const v of verifications) {
      expect(v.valid).toBe(true);
      expect(v.entriesVerified).toBeGreaterThanOrEqual(2);
    }

    const totalMs = Date.now() - t0;
    console.log(
      `[20-Member Live Audit] tenants=${COUNT} registerMs=${registerMs}ms uploadMs=${uploadMs}ms totalMs=${totalMs}ms idorBlocked=${idorResults.length * 2}/${idorResults.length * 2} badUploadsBlocked=${badUploads.length}/${badUploads.length} ledgersVerified=${verifications.length}/${COUNT}`
    );
  }, 60_000);
});
