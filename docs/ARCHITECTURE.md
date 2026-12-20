# Architecture

## System Components

```
┌─────────────────────────────┐
│ React 19 + Vite + Tailwind  │  (/src/)
│  - Zero localStorage JWTs   │
│  - HttpOnly cookie + CSRF   │
└──────────────┬──────────────┘
               │ HTTPS / JSON (/api/*)
               ▼
┌─────────────────────────────┐
│ Express 4 API + Vite Dev    │  (/server.ts, /server/)
│  - Auth & DB Sessions       │
│  - Per-account throttle     │
│  - Services & Atomic Scans  │
│  - Ledger Service (FOR UPD) │
└───────┬────────────┬────────┘
        │            │
        ▼            ▼
┌──────────────┐  ┌──────────────────────────┐
│ PostgreSQL / │  │ Core Libraries           │
│ PGlite       │  │  (/src/lib/)             │
│  - tenants   │  │  - detectors/            │
│  - users     │  │  - cloud/ (crypto, ssrf) │
│  - sessions  │  │  - ledger/ (Ed25519)     │
│  - findings  │  │  - drafts/ (EN/TE/HI)    │
│  - incidents │  │  - synthetic/            │
│  - ledger    │  │  - verify/               │
└──────────────┘  └──────────────────────────┘
```

## Key Flows

1. **Authentication**: `POST /api/auth/login` verifies bcrypt hash (with dummy hash on missing account to reduce timing oracle), enforces per-account sliding-window throttling, inserts a row in `sessions`, and sets an `HttpOnly`, `SameSite` cookie. Protected routes verify the session row is active and refresh authoritative `role` and `tenantId` from the database on every request.
2. **Discovery Scan**: `startAndExecuteScan` reads all objects into memory, runs `detectors`, scrubs raw PII, and performs an atomic DB transaction swapping findings for the source so mid-scan failures never discard prior inventory.
3. **Exposure Verification**: Two-stage check (container listing + anonymous HTTP fetch) guarded by DNS-resolved IP filtering, disabled redirects, and a 1 MB response drain cap.
4. **Evidence Ledger**: Every material action appends an RFC 8785 canonicalized event inside a transaction locked with `FOR UPDATE` per tenant. Checkpoints are signed with Ed25519 and persisted with `reason` for deduplication.
5. **Offline Verification**: Exported packs can be validated via `scripts/verify-pack.ts` or `/verifier.html` without contacting the server, optionally pinned to an external SHA-256 signing-key fingerprint.
