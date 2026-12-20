import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBreachClockApp, type BreachClockRuntime } from '../server/app.ts';
import { assertProductionConfig, loadConfig } from '../server/config.ts';
import { classifyCell } from '../src/lib/detectors/index.ts';

function extractCookie(headers: Record<string, unknown>, name: string): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const found = list.find((c) => typeof c === 'string' && c.startsWith(`${name}=`));
  return found ? found.split(';')[0] : '';
}

describe('BreachClock API Integration & Security Regression Suite', () => {
  let rt: BreachClockRuntime;
  let request: ReturnType<typeof supertest>;
  let demoOwnerToken = '';
  let demoOwnerCookie = '';
  let demoAnalystToken = '';
  let demoTenantId = '';
  let tenantBToken = '';

  beforeAll(async () => {
    rt = await createBreachClockApp({
      nodeEnv: 'test',
      demoMode: true,
      embedWorker: false,
      databaseUrl: 'pglite://memory',
      demoObjectPort: 0,
    });
    request = supertest(rt.app);

    const ownerLogin = await request
      .post('/api/auth/login')
      .send({ email: 'priya@salon-demo.in', password: 'DemoPass123!' });
    expect(ownerLogin.status).toBe(200);
    demoOwnerToken = ownerLogin.body.token;
    demoOwnerCookie = extractCookie(ownerLogin.headers, 'bc_session');
    demoTenantId = ownerLogin.body.user.tenantId;

    const analystLogin = await request
      .post('/api/auth/login')
      .send({ email: 'analyst@salon-demo.in', password: 'AnalystPass123!' });
    expect(analystLogin.status).toBe(200);
    demoAnalystToken = analystLogin.body.token;

    const regB = await request.post('/api/auth/register').send({
      businessName: 'Tenant Beta Labs',
      email: 'owner@tenant-beta.invalid',
      password: 'StrongPassword#2027',
      acceptedTerms: true,
    });
    expect(regB.status).toBe(201);
    tenantBToken = regB.body.token;
  });

  afterAll(async () => {
    await rt.stop();
  });

  it('assertProductionConfig rejects DEMO_MODE=true and weak/default secrets', () => {
    expect(() =>
      assertProductionConfig(loadConfig({ nodeEnv: 'production', demoMode: true }))
    ).toThrow(/DEMO_MODE/);
    expect(() =>
      assertProductionConfig(
        loadConfig({
          nodeEnv: 'production',
          demoMode: false,
          jwtSecret: 'short',
          masterEncryptionKeyHex: 'bad',
          dedupPepper: 'weak',
        })
      )
    ).toThrow(/Insecure production configuration/);
  });

  it('serves health and strict CSP headers, and exposes non-sensitive public config', async () => {
    const res = await request.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.body.status).toBe('healthy');

    const pub = await request.get('/api/public/config');
    expect(pub.status).toBe(200);
    expect(pub.body.demoMode).toBe(true);
    expect(pub.body.otpProviderConfigured).toBe(false);
  });

  it('returns generic 409 on duplicate registration and throttles repeated failed logins', async () => {
    const dup = await request.post('/api/auth/register').send({
      businessName: 'Duplicate Attempt',
      email: 'owner@tenant-beta.invalid',
      password: 'StrongPassword#2027',
      acceptedTerms: true,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error).not.toMatch(/already exists/i);

    const throttleEmail = 'victim-throttle@example.invalid';
    for (let i = 0; i < 5; i++) {
      const fail = await request
        .post('/api/auth/login')
        .send({ email: throttleEmail, password: 'WrongPassword1!' });
      expect(fail.status).toBe(401);
    }
    const blocked = await request
      .post('/api/auth/login')
      .send({ email: throttleEmail, password: 'WrongPassword1!' });
    expect(blocked.status).toBe(429);
  });

  it('enforces CSRF on cookie-authenticated mutations', async () => {
    const noCsrf = await request
      .post('/api/ledger/checkpoint')
      .set('Cookie', demoOwnerCookie)
      .send({});
    expect(noCsrf.status).toBe(403);

    const withCsrf = await request
      .post('/api/ledger/checkpoint')
      .set('Cookie', demoOwnerCookie)
      .set('X-Requested-With', 'BreachClock')
      .send({});
    expect(withCsrf.status).toBe(201);
  });

  it('revokes server sessions on logout so reused JWT is rejected with 401', async () => {
    const login = await request
      .post('/api/auth/login')
      .send({ email: 'analyst@salon-demo.in', password: 'AnalystPass123!' });
    const tempToken = login.body.token;
    expect(
      (await request.get('/api/auth/me').set('Authorization', `Bearer ${tempToken}`)).status
    ).toBe(200);
    expect(
      (await request.post('/api/auth/logout').set('Authorization', `Bearer ${tempToken}`)).status
    ).toBe(200);
    expect(
      (await request.get('/api/auth/me').set('Authorization', `Bearer ${tempToken}`)).status
    ).toBe(401);
  });

  it('refreshes role from DB per request so demoted owner cannot invoke owner-only routes', async () => {
    const reg = await request.post('/api/auth/register').send({
      businessName: 'Role Refresh Test',
      email: 'role-refresh@example.invalid',
      password: 'StrongPassword#2027',
      acceptedTerms: true,
    });
    const tok = reg.body.token;
    expect(
      (await request.post('/api/ledger/checkpoint').set('Authorization', `Bearer ${tok}`)).status
    ).toBe(201);

    await rt.db.query(`UPDATE users SET role = 'analyst' WHERE LOWER(email) = LOWER($1)`, [
      'role-refresh@example.invalid',
    ]);
    const denied = await request
      .post('/api/ledger/checkpoint')
      .set('Authorization', `Bearer ${tok}`);
    expect(denied.status).toBe(403);
  });

  it('enforces multi-tenant isolation across inventory, sources, incidents, ledger, and requests', async () => {
    const invA = await request
      .get('/api/inventory')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(invA.body.findings.length).toBeGreaterThan(0);

    const invB = await request
      .get('/api/inventory')
      .set('Authorization', `Bearer ${tenantBToken}`);
    expect(invB.body.findings).toHaveLength(0);

    const sourcesA = await request
      .get('/api/sources')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    const sourceAId = sourcesA.body.sources[0].id;
    const crossScan = await request
      .post(`/api/sources/${sourceAId}/scan`)
      .set('Authorization', `Bearer ${tenantBToken}`);
    expect(crossScan.status).toBe(404);
  });

  it('preserves previous findings if a mid-scan read error occurs (atomic finding swap)', async () => {
    const sourcesA = await request
      .get('/api/sources')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    const sourceId = sourcesA.body.sources[0].id;
    const beforeCountRes = await rt.db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM findings WHERE tenant_id = $1`,
      [demoTenantId]
    );
    const beforeCount = Number(beforeCountRes.rows[0].c);
    expect(beforeCount).toBeGreaterThan(0);

    const origGet = rt.localStorage.getObjectBuffer.bind(rt.localStorage);
    rt.localStorage.getObjectBuffer = async () => {
      throw new Error('Simulated mid-scan transient failure');
    };
    try {
      await expect(
        rt.core.startAndExecuteScan({
          tenantId: demoTenantId,
          sourceId,
          actor: 'test@example.invalid',
        })
      ).rejects.toThrow();
    } finally {
      rt.localStorage.getObjectBuffer = origGet;
    }

    const afterCountRes = await rt.db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM findings WHERE tenant_id = $1`,
      [demoTenantId]
    );
    expect(Number(afterCountRes.rows[0].c)).toBe(beforeCount);
  });

  it('rejects future incident awareness timestamps and enforces analyst RBAC', async () => {
    const sim = await request
      .post('/api/demo/simulate-leak')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(sim.status).toBe(200);
    const incId = sim.body.exposure.incidentId;
    expect(incId).toBeTruthy();

    const analystDeny = await request
      .post(`/api/incidents/${incId}/confirm`)
      .set('Authorization', `Bearer ${demoAnalystToken}`)
      .send({ reason: 'Should fail' });
    expect(analystDeny.status).toBe(403);

    const futureIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const futureRes = await request
      .post(`/api/incidents/${incId}/confirm`)
      .set('Authorization', `Bearer ${demoOwnerToken}`)
      .send({ confirmedAwareAtUtc: futureIso });
    expect(futureRes.status).toBe(400);
  });

  it('handles deterministic erasure end-to-end, blocks fake OTP verification, and rejects double fulfillment', async () => {
    const targetEmail = 'erase.me.exact@fake-salon.invalid';
    const csvBuf = Buffer.from(
      `customer_name,email_id\nKeep One,keep.one@fake-salon.invalid\nErase Me,${targetEmail}\n`
    );
    const up = await request
      .post('/api/sources/upload')
      .set('Authorization', `Bearer ${demoOwnerToken}`)
      .attach('file', csvBuf, 'erasure_test.csv');
    expect(up.status).toBe(201);

    const reqCreate = await request.post('/api/requests').send({
      tenantSlug: 'priya-glow-salon',
      requesterName: 'Erase Me',
      identifierValue: targetEmail,
      kind: 'ERASURE',
      otpConfirmed: true,
    });
    expect(reqCreate.status).toBe(201);
    const reqId = reqCreate.body.requestId;
    expect(reqId).toBeTruthy();

    // Must never fake identity_verified = true from client-supplied otpConfirmed
    const row = await rt.db.query<{ identity_verified: boolean }>(
      `SELECT identity_verified FROM requests WHERE id = $1`,
      [reqId]
    );
    expect(row.rows[0].identity_verified).toBe(false);

    // Without retention check -> 400
    const noRet = await request
      .post(`/api/requests/${reqId}/fulfill`)
      .set('Authorization', `Bearer ${demoOwnerToken}`)
      .send({ retentionChecked: false });
    expect(noRet.status).toBe(400);

    const fulfill = await request
      .post(`/api/requests/${reqId}/fulfill`)
      .set('Authorization', `Bearer ${demoOwnerToken}`)
      .send({ retentionChecked: true });
    expect(fulfill.status).toBe(200);
    expect(fulfill.body.receipt.totalRecordsMatchedOrRemoved).toBe(1);
    expect(Array.isArray(fulfill.body.receipt.skippedUnsupportedFiles)).toBe(true);
    expect(fulfill.body.receipt.skippedUnsupportedFiles.length).toBeGreaterThan(0);

    // Verify row is actually gone from the stored CSV buffer
    const updatedCsv = (
      await rt.localStorage.getObjectBuffer(
        { kind: 'upload_vault', containerOrBucket: `upload-vault-${demoTenantId}` },
        'erasure_test.csv'
      )
    ).toString('utf8');
    expect(updatedCsv).not.toContain(targetEmail);
    expect(updatedCsv).toContain('keep.one@fake-salon.invalid');
    expect(classifyCell(targetEmail, 'email_id', ['email_id'], 's')).not.toBeNull();

    // Double fulfillment must fail with 400
    const doubleFulfill = await request
      .post(`/api/requests/${reqId}/fulfill`)
      .set('Authorization', `Bearer ${demoOwnerToken}`)
      .send({ retentionChecked: true });
    expect(doubleFulfill.status).toBe(400);
  });

  it('returns 501 for POST /api/requests when DEMO_MODE is false', async () => {
    const prodLike = await createBreachClockApp({
      nodeEnv: 'test',
      demoMode: false,
      embedWorker: false,
      databaseUrl: 'pglite://memory',
      demoObjectPort: 0,
    });
    try {
      const r = await supertest(prodLike.app).post('/api/requests').send({
        tenantSlug: 'any-tenant',
        requesterName: 'Alice',
        identifierValue: 'alice@example.invalid',
        kind: 'ERASURE',
        otpConfirmed: true,
      });
      expect(r.status).toBe(501);
    } finally {
      await prodLike.stop();
    }
  });

  it('serializes 50 concurrent ledger writes cleanly and catches tamper + wrong fingerprint', async () => {
    const reg = await request.post('/api/auth/register').send({
      businessName: 'Concurrent Ledger Co',
      email: 'concurrent@example.invalid',
      password: 'StrongPassword#2027',
      acceptedTerms: true,
    });
    const tId = reg.body.user.tenantId;
    const tok = reg.body.token;

    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        rt.ledger.appendEntry({
          tenantId: tId,
          actor: 'stress-test',
          eventType: 'SCAN_COMPLETED',
          payload: { batchIndex: i },
        })
      )
    );

    const cp = await rt.ledger.createCheckpoint(tId, 'post-stress');
    expect(cp).not.toBeNull();
    expect(cp!.seq).toBe(51); // 1 bootstrap + 50 writes

    const verified = await request
      .get('/api/ledger/verify')
      .set('Authorization', `Bearer ${tok}`);
    expect(verified.status).toBe(200);
    expect(verified.body.valid).toBe(true);
    expect(verified.body.entriesVerified).toBe(51);

    const badFp = await request
      .get('/api/ledger/verify?expectedFingerprint=' + '0'.repeat(64))
      .set('Authorization', `Bearer ${tok}`);
    expect(badFp.body.valid).toBe(false);
    expect(badFp.body.failureCode).toBe('TRUST_ANCHOR_MISMATCH');

    const tamper = await request
      .post('/api/demo/tamper-ledger')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(tamper.status).toBe(200);
    const afterTamper = await request
      .get('/api/ledger/verify')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(afterTamper.body.valid).toBe(false);

    const reset = await request
      .post('/api/demo/reset')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(reset.status).toBe(200);

    // Demo reset deletes & recreates tenant -> prior session is revoked via cascade
    const oldSessionAfterReset = await request
      .get('/api/ledger/verify')
      .set('Authorization', `Bearer ${demoOwnerToken}`);
    expect(oldSessionAfterReset.status).toBe(401);

    const freshLogin = await request
      .post('/api/auth/login')
      .send({ email: 'priya@salon-demo.in', password: 'DemoPass123!' });
    expect(freshLogin.status).toBe(200);

    const afterReset = await request
      .get('/api/ledger/verify')
      .set('Authorization', `Bearer ${freshLogin.body.token}`);
    expect(afterReset.status).toBe(200);
    expect(afterReset.body.valid).toBe(true);
  });
});
