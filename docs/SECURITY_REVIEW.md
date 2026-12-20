# Security Review & Remediation Summary

This document summarizes the security audit and remediation work applied to BreachClock.

## Remediated Findings

| Area | Finding | Remediation |
| --- | --- | --- |
| Authentication & Sessions | JWT stored in `localStorage`; stale role claims persisted in JWT until expiration; logout did not revoke session server-side | Removed `localStorage`/`sessionStorage` token persistence; switched to `HttpOnly` `SameSite` cookies + DB-backed `sessions` table with logout revocation and per-request DB refresh of `role`, `tenantId`, and `isDemoTenant`. |
| CSRF & Login Abuse | Cookie-authenticated mutations lacked CSRF protection; login had no per-account throttling; registration leaked account existence via distinct 409 messages; timing oracle on unknown emails | Added `Origin` / `X-Requested-With: BreachClock` CSRF enforcement on cookie-auth mutations, sliding-window per-account `LoginAttemptThrottle`, dummy bcrypt verification for unknown accounts, and generic registration conflict response. |
| Tenant Isolation | Need strict server-derived tenant scoping and atomic multi-step writes | Enforced server-side `tenantId` scoping across all queries, transactions, ledger operations, uploads, and erasure; wrapped user registration in a DB transaction; converted `startAndExecuteScan` to scan-then-atomic-swap so mid-scan errors never wipe prior inventory. |
| SSRF & Network Egress | Exposure checks and Azure OpenAI enrichment needed strict destination validation | Added `isPrivateOrReservedIp` (IPv4 private/loopback/link-local/metadata/CGNAT/multicast and IPv6 `::1`, `fc00::/7`, `fe80::/10`, `::ffff:` mapped), real DNS resolution (`dns.lookup({ all: true })`), manual redirect handling, 1 MB response drain cap, Azure connection-string parser disallowing duplicate keys and non-blob endpoints/SAS, and `*.openai.azure.com` host allowlist for LLM enrichment. |
| Archive & Document Parsing | Risk of ZIP bombs, path traversal, XML DTD/XXE expansion, and silent partial PDF/XLSX handling | Enforced `MAX_ZIP_ENTRIES=200`, `MAX_ZIP_ENTRY_BYTES=15MB`, `MAX_ZIP_TOTAL_BYTES=50MB`, `MAX_COMPRESSION_RATIO=100`, zip path-traversal check, XML DTD/ENTITY rejection, and honest `extractionStatus` (`ok` / `partial` / `unsupported`) with warnings. |
| Local Storage Simulator | Uncaught `decodeURIComponent` threw `URIError` crashing the local simulator HTTP server | Wrapped decoding in `try/catch`, returning HTTP 400 on malformed percent-encoding, and enforced normalized object-key traversal guards. |
| Ledger & Offline Verifier | Missing signing keys during verification silently generated new keys; offline HTML verifier lacked CSP/external trust-anchor input and risked DOM injection; `-0` canonicalization edge case | Verification now fails cleanly when signing keys are absent; added RFC 8785 `-0` normalization, strict hex/ISO/tenant_id/duplicate-seq checks, external SHA-256 fingerprint pinning, and rewrote `public/verifier.html` using pure `textContent` DOM nodes + strict CSP. |
| Privacy & Identity Verification | Demo intake stored `identity_verified = TRUE` based on client-supplied `otpConfirmed` | Demo intake now records `identity_verified = FALSE` (`DEMO_SIMULATED_UNVERIFIED`); production `POST /api/requests` returns `501` until a real OTP provider is integrated. |
| Draft Generation & Injection | User-controlled fields could inject `[BUSINESS_CONTACT_SLOT]` tokens or trick heading checks via inline numbers like `1.5%` | Sanitized control tokens and placeholder collisions, anchored section heading validation to start-of-line (`^\s*N\.\s+`), removed dead code, and enforced `NOT LEGAL ADVICE` + `MACHINE-DRAFTED` banners. |
| Secrets & Production Guard | Worker compose lacked required env vars; Azure Bicep omitted mandatory production env vars; dev secrets needed zero hardcoded literals | Generated CSPRNG dev secrets for local `pglite://` only (gitignored), enforced strict `assertProductionConfig` rejecting `DEMO_MODE=true` and weak secrets, and updated `infra/docker-compose.yml` and `infra/azure/main.bicep`. |

## Remaining Limitations

See [`LIMITATIONS.md`](LIMITATIONS.md) for the exact list of items required before production deployment with real customer data.
