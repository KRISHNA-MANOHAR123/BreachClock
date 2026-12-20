# Changelog

All notable changes to BreachClock are documented in this file.

## [1.1.0-hardened] - 2026-12-20

### Security
- Removed `localStorage` JWT persistence; added HttpOnly cookie sessions backed by server-side `sessions` revocation table and live database role/tenant lookup on every request.
- Added CSRF verification (`Origin`/`X-Requested-With: BreachClock`) on mutating cookie-authenticated endpoints.
- Added per-account login throttling, constant-time dummy bcrypt check on unknown emails, and generic registration conflict response to mitigate account enumeration.
- Hardened SSRF protections with DNS resolution blocking private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses, strict Azure connection-string parsing, container-name validation, Azure OpenAI endpoint allowlisting, and a 1 MB response-drain cap.
- Hardened OOXML ZIP extraction against forged headers, excessive entry count, decompression ratios, path traversal, and XML DTD/ENTITY declarations.
- Added external trust-anchor public-key fingerprint verification to the BC1 ledger verifier, CLI script, and offline browser verifier (`public/verifier.html`), and converted offline verifier rendering to pure DOM `textContent` construction with strict CSP.
- Upgraded major dependencies (`adm-zip` 0.6.1, `csv-parse` 7.0.3, `vitest` 5.1.2, `zod` 4.6.7, `multer` 2.5.0, `helmet` 9.0.0, `express-rate-limit` 8.7.6).
- Removed fake `identity_verified = TRUE` marking on demo intake requests and unchecked the demo OTP acknowledgement checkbox by default.
- Replaced hardcoded dev fallback secrets with CSPRNG-generated ephemeral secrets (never used in production).

### Fixed
- Atomic transactional finding replacement during scans prevents wiping prior inventory when a scan fails mid-stream.
- Fixed `URIError` crash and path traversal edge case in `LocalSimulatedObjectStorage`.
- Fixed `infra/docker-compose.yml` worker missing required `JWT_SECRET` and `DEDUP_PEPPER` environment variables.
- Fixed `infra/azure/main.bicep` missing runtime env vars (`DATABASE_URL`, `MASTER_ENCRYPTION_KEY_HEX`, `DEDUP_PEPPER`, `DEMO_MODE=false`, `NODE_ENV=production`).
- Fixed honest extraction/erasure reporting for compressed PDFs and unsupported erasure formats (XLSX/DOCX/PDF).
- Fixed test suite regressions in `api.test.ts` (real known-email erasure verification, real double-fulfillment test, auth/session/SSRF/CSRF tests).
