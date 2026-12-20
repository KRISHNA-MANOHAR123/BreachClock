# Security Summary

## Reviewed Files

- **Backend & Server**: `server.ts`, `server/config.ts`, `server/db.ts`, `server/auth.ts`, `server/secretsVault.ts`, `server/ledgerService.ts`, `server/services.ts`, `server/app.ts`
- **Core Libraries**: `src/lib/detectors/` (`engine.ts`, `verhoeff.ts`, `masking.ts`, `types.ts`), `src/lib/cloud/` (`cryptoEnvelope.ts`, `storage.ts`, `extractors.ts`, `exposure.ts`, `secretsAndQueue.ts`), `src/lib/ledger/index.ts`, `src/lib/drafts/index.ts`, `src/lib/synthetic/` (`generator.ts`, `benchmark.ts`), `src/lib/verify/index.ts`
- **Frontend & Offline Verifier**: `src/api.ts`, `src/App.tsx`, `src/screens/HomeAndSources.tsx`, `src/screens/DataMapAndExposure.tsx`, `src/screens/IncidentScreen.tsx`, `src/screens/LedgerAndRequests.tsx`, `public/verifier.html`
- **Infrastructure, Tooling & Tests**: `infra/Dockerfile`, `infra/docker-compose.yml`, `infra/azure/main.bicep`, `.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `scripts/benchmark.ts`, `scripts/verify-pack.ts`, `tests/*.test.ts`

## Issues Resolved

| Issue | Severity | Fix Applied |
| --- | --- | --- |
| Stale role claims & browser-stored tokens | High | Removed `localStorage`/`sessionStorage` token storage; switched to `HttpOnly` `SameSite` cookies backed by a revocable database `sessions` table that refreshes each user's authoritative role and tenant from the database on every request. |
| Missing CSRF guard, login throttling, and account-existence hints | High | Required same-origin `Origin` or `X-Requested-With: BreachClock` on cookie-authenticated mutations; added per-account sliding-window throttling, dummy password comparison for unknown emails, and generic duplicate-registration responses. |
| Internal network / metadata reachability on exposure checks and optional AI enrichment | High | Added DNS-resolved IP filtering covering private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses; disabled automatic redirects; capped response drains at 1 MB; restricted Azure OpenAI calls to `*.openai.azure.com`; hardened Azure Blob connection-string parsing against duplicate keys and endpoint overrides. |
| Archive expansion and unsafe XML declarations in uploaded office files | High | Enforced entry-count (200), per-entry (15 MB), total (50 MB), and compression-ratio (100x) caps, rejected `../` paths in ZIP headers, and rejected XML DTD/ENTITY declarations. |
| Uncaught URL-decoding crash in local storage simulator | Medium | Wrapped path decoding in `try/catch` (returning HTTP 400 on malformed encoding) and enforced normalized object-key traversal guards. |
| Mid-scan read failure wiping prior discovery inventory | Medium | Changed scan execution to read and classify all objects first, then swap findings atomically inside a single database transaction. |
| Demo data-principal intake recording unverified identity as verified | Medium | Demo intake now stores `identity_verified = false`; production `POST /api/requests` returns `501` until a real OTP provider is configured. |
| Silent key regeneration during ledger verification & unanchored offline verifier | Medium | Verification now fails cleanly if signing keys are missing; added RFC 8785 `-0` normalization, duplicate-sequence/tenant/format checks, external SHA-256 fingerprint pinning, and rewrote `public/verifier.html` using pure `textContent` DOM nodes and a strict CSP. |
| Column-header boundary regex missing underscore-separated names | High (Accuracy) | Replaced `\b` with alphanumeric lookarounds in `HEADER_PATTERNS` so headers like `bank_account_no` and `order_id` match accurately, lifting benchmark precision and recall to `1.0000` across all 8 data types. |
| Production compose/Bicep missing required environment variables | Medium | Wired `JWT_SECRET`, `MASTER_ENCRYPTION_KEY_HEX`, `DEDUP_PEPPER`, and `DEMO_MODE=false` across both API/worker compose services and Azure Bicep templates. |

## Safeguards Verified

- Server-derived `tenant_id` scoping across sources, scans, inventory, exposure checks, incidents, drafts, ledger records, and erasure receipts.
- Strict `assertProductionConfig` startup checks blocking `DEMO_MODE=true` and weak/default keys in production.
- Atomic row-bound AES-256-GCM envelope encryption with strict hex length validation for key, IV, auth tag, and ciphertext.
- Honest extraction and erasure status reporting (`partial`/`unsupported` warnings for compressed PDFs and `skippedUnsupportedFiles` for XLSX/DOCX/PDF erasure).
- Dependency audit clean (`bun audit`: 0 vulnerabilities across 414 packages).

## PoC Verification

1. **Cookie CSRF, Logout Revocation & Live Role Refresh (`tests/api.test.ts`)**
   - Sent a cookie-authenticated `POST /api/ledger/checkpoint` without `Origin` or `X-Requested-With` -> received **403**. Repeating with `X-Requested-With: BreachClock` -> received **201**.
   - Called `POST /api/auth/logout` and replayed the prior token against `GET /api/auth/me` -> received **401**.
   - Demoted a newly registered owner to `analyst` directly in the database and retried `POST /api/ledger/checkpoint` with the original token -> immediately received **403**.
2. **External Network & Azure Configuration Guards (`tests/cloud.test.ts`, `tests/drafts.test.ts`)**
   - Tested `performAnonymousFetchProof('http://169.254.169.254/latest/meta-data')`, `https://127.0.0.1/secret`, and `https://[::ffff:127.0.0.1]/secret` -> all blocked before connecting.
   - Tested Azure connection strings containing `QueueEndpoint`, `SharedAccessSignature`, duplicate `AccountName`, and `../escape` container names -> all rejected.
   - Supplied `http://169.254.169.254/latest/meta-data` as an Azure OpenAI endpoint -> blocked by allowlist and fell back to deterministic template with `fallbackReason` mentioning SSRF policy.
3. **Malformed Storage Path & Archive Hardening (`tests/cloud.test.ts`)**
   - Requested `/buckets/%E0%A4%A/file.csv` and `/buckets/demo/..%2Fsecret.csv` against `LocalSimulatedObjectStorage` -> both returned HTTP **400** while subsequent valid requests still returned **200**.
   - Passed a DOCX with `<!DOCTYPE>`/`<!ENTITY>`, a raw-patched `../escape.xml` ZIP entry, a 205-entry ZIP, and a 2 MB repetitive compression-bomb DOCX -> all rejected with specific validation errors.
4. **Evidence Ledger & Offline CLI Pinning (`tests/ledger.test.ts`, `scripts/verify-pack.ts`)**
   - Exported a live demo evidence pack (5 entries, 1 checkpoint) and ran `verify-pack.ts --fingerprint <actual>` -> `valid: true`, `trustAnchorVerified: true`, exit code `0`.
   - Re-ran with a mismatched 64-zero fingerprint -> `valid: false`, `failureCode: TRUST_ANCHOR_MISMATCH`, exit code `1`.
5. **Unverified Intake & Atomic Erasure (`tests/api.test.ts`)**
   - Uploaded a deterministic CSV containing `erase.me.exact@fake-salon.invalid`, submitted a demo erasure request with `otpConfirmed: true`, verified the DB stored `identity_verified: false`, confirmed fulfillment without `retentionChecked` returned **400**, fulfilled with `retentionChecked: true`, asserted `totalRecordsMatchedOrRemoved === 1`, verified the row was removed from the CSV while `keep.one@fake-salon.invalid` remained, confirmed `skippedUnsupportedFiles` flagged binary files, and asserted a second fulfillment returned **400**.
   - Repeated `POST /api/requests` with `demoMode: false` -> returned **501**.
6. **Atomic Scan Swap (`tests/api.test.ts`)**
   - Forced `getObjectBuffer` to throw mid-scan and asserted prior inventory finding counts remained intact after the failed scan.
