# BreachClock

**DPDP India 72-hour data-protection copilot for small Indian businesses.**  
*From leaked file to filed report draft in under 72 hours, with tamper-evident proof.*

> **Not legal advice.** Every generated breach notice, regulator report, and user notification is machine-drafted, clearly bannered as requiring human and legal review, and never auto-sends.

## What BreachClock Does

1. **Discover & Classify Personal Data** — Scans local/simulated buckets, direct uploads (CSV, JSON, XLSX, DOCX, text-layer PDF), or configured Azure Blob Storage containers for Indian personal data: Aadhaar (Verhoeff-validated + context-gated), PAN, IFSC, UPI, mobile numbers, emails, bank accounts, and dates of birth. Raw identifiers are never persisted in scan findings or reports—only masked previews and keyed HMAC deduplication tokens.
2. **Verify Public Exposure** — Two-stage proof checks (container/prefix listing + anonymous HTTP fetch) with SSRF defenses, DNS IP validation, disabled redirects, and strict stream-drain caps.
3. **Run the 72-Hour Incident Clock** — Opens an incident timeline from the earliest awareness timestamp, tracks reminder milestones, logs false-positive closures or extension requests, and generates English, Telugu, and Hindi breach notice drafts with strict PII scrubbing.
4. **Tamper-Evident Ledger & Offline Verifier** — Records incident actions in a hash-chained, Ed25519-signed PostgreSQL ledger (`FOR UPDATE` serialized per tenant). Exports downloadable evidence packs verifiable offline using either `npm run verify-pack` or the standalone zero-dependency `/verifier.html` page (with optional external trust-anchor SHA-256 fingerprint pinning).
5. **Data Principal Requests & Erasure** — Intakes access/correction/erasure requests with tenant-scoped CSV/JSON record erasure, honest reporting of unsupported binary formats (XLSX/DOCX/PDF), and explicit separation between demo-simulated requests and real identity verification.

## Feature Classification (Honest Status)

| Capability | Status | Notes |
| --- | --- | --- |
| PII detector engine (Aadhaar Verhoeff, PAN, IFSC, UPI, mobile, email, bank, DOB) | **Implemented & Tested** | Context-gated, Unicode whitespace normalization, benchmarked via `npm run benchmark`. |
| Multi-tenant auth, sessions, CSRF, login throttling, RBAC | **Implemented & Tested** | HttpOnly/SameSite cookies, DB-backed revocable sessions, live DB role refresh per request, per-account throttling. |
| Hash-chained Ed25519 evidence ledger & external trust-anchor verify | **Implemented & Tested** | Transactional `FOR UPDATE` sequencing, RFC 8785 canonicalization, CLI + standalone offline HTML verifier. |
| SSRF-hardened exposure checks & ZIP-bomb-hardened extraction | **Implemented & Tested** | DNS-resolved private/metadata IP blocking, manual redirects, 1 MB drain cap, zip entry/ratio/DTD limits. |
| Multilingual report drafts (EN / TE / HI) + prompt-injection guard | **Implemented & Tested** | Template-first drafting; optional Azure OpenAI enrichment restricted to `*.openai.azure.com`. |
| CSV / array-JSON tenant-scoped erasure | **Implemented & Tested** | Deterministic row removal with honest warnings for unsupported formats. |
| Synthetic demo environment & local simulated object storage | **Demo-Only** | Active only when `DEMO_MODE=true`. Production startup rejects `DEMO_MODE=true`. |
| Data principal OTP identity verification | **Disabled in Production** | Demo intake records `identity_verified: false` (`DEMO_SIMULATED_UNVERIFIED`). Production `POST /api/requests` returns `501` until a real OTP provider is configured. |
| PDF `FlateDecode` / OCR scanning & automated XLSX/DOCX/PDF erasure | **Partially Implemented** | Text-layer PDF extraction works; compressed/scanned PDFs emit honest `partial`/`unsupported` warnings. Binary erasure skips and reports affected files. |
| External HSM / Key Vault signing key custody & off-platform anchor log | **Planned** | Keys are currently stored envelope-encrypted in DB (`AES-256-GCM`). See `docs/LIMITATIONS.md`. |
| Durable multi-instance blob vault for direct uploads | **Planned** | Local simulated storage is for dev/demo; production requires Azure Blob Storage or equivalent. |

## Architecture Overview

- **Frontend (`/src/`)**: React 19, Vite 8, Tailwind CSS v4, TypeScript. Zero `localStorage`/`sessionStorage` JWT storage; uses HttpOnly cookies with `X-Requested-With: BreachClock` CSRF header.
- **Backend (`/server.ts`, `/server/`)**: Express 4 API + Vite middleware in development (static `dist/` in production). Supports both real PostgreSQL (`DATABASE_URL=postgres://...`) and embedded PGlite (`pglite://.pglite`) for local/demo execution.
- **Core Libraries (`/src/lib/`)**:
  - `detectors/` — Indian PII detection, Verhoeff checksums, masking, raw-PII scrubber
  - `cloud/` — AES-256-GCM envelope crypto, safe archive/document extractors, SSRF-hardened exposure checker, Azure Blob & local simulator
  - `ledger/` — Canonical JSON hashing, Ed25519 chain/checkpoint verification, trust-anchor pinning
  - `drafts/` — Multilingual DPDP templates, control-token sanitization, optional Azure OpenAI enrichment
  - `synthetic/` — Synthetic dataset generator and precision/recall benchmark runner
  - `verify/` — Shared evidence pack verification helper
- **Offline Verifier (`/public/verifier.html`)**: Self-contained browser verifier using pure DOM `textContent` construction and a strict CSP.
- **CLI Tools (`/scripts/`)**: `benchmark.ts` and `verify-pack.ts`.

## Quickstart (Local / Demo)

```bash
npm install
cp .env.example .env
# Edit .env if desired; in local pglite:// mode, CSPRNG dev secrets are persisted to .pglite/.dev-secrets.json
npm run dev
```

Open `http://localhost:3000`.

Demo personas are only shown when `DEMO_MODE=true` (returned by `GET /api/public/config`). Production mode enforces `DEMO_MODE=false`, a strong `JWT_SECRET` (32+ chars), strong `DEDUP_PEPPER` (32+ chars), and a 64-hex `MASTER_ENCRYPTION_KEY_HEX`.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Express + Vite dev server on port 3000 |
| `npm run build` | Build production frontend bundle to `dist/` |
| `npm start` | Start production server (`NODE_ENV=production`) |
| `npm run lint` | Run TypeScript typecheck |
| `npm test` | Run Vitest unit, security-regression, and API integration tests |
| `npm run benchmark` | Run synthetic PII precision/recall benchmark |
| `npm run verify-pack -- <pack.json> [--fingerprint <sha256>]` | Verify an exported evidence pack from the CLI |

## Production Deployment

Docker and Azure Bicep templates live under `/infra/`. Before deploying to production, review:

- [`SECURITY.md`](SECURITY.md) — Vulnerability disclosure & key-rotation procedure
- [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) — Current production blockers
- [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) — Audit remediation log
- [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) — Trust boundaries & mitigations
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Data-flow & component design

## Repository Hygiene Note

Before publishing a fork or mirror to a public GitHub repository, confirm that `.env`, `.pglite/`, and `dist/` remain untracked (all are listed in `.gitignore`).

## License

MIT — see [`LICENSE`](LICENSE).
