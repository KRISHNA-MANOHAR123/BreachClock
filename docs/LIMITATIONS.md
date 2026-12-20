# Known Limitations & Production Blockers

BreachClock is engineered for open-source review, testing, and synthetic demo workflows. Before operating BreachClock with real Indian personal data or relying on it for regulatory filings, address the following blockers:

1. **No Real Identity-Verification (OTP) Provider**
   - Production `POST /api/requests` intentionally returns `501 Not Implemented`.
   - Demo mode (`DEMO_MODE=true`) stores `identity_verified = false` (`DEMO_SIMULATED_UNVERIFIED`). Never enable unverified erasure/access fulfillment against real customer records.
2. **Envelope Keys Stored in Database (No External HSM / Key Vault Custody Yet)**
   - Tenant Ed25519 signing keys are encrypted with AES-256-GCM using `MASTER_ENCRYPTION_KEY_HEX` and stored in PostgreSQL.
   - An attacker with both database read access and `MASTER_ENCRYPTION_KEY_HEX` could forge new ledger signatures unless users pin an external trust-anchor SHA-256 fingerprint. Integrate Azure Key Vault / HSM-backed signing for production.
3. **No Off-Platform Immutable Anchor Log**
   - Checkpoints are persisted and signed in PostgreSQL. A full database rollback could truncate recent history unless checkpoint roots are anchored to an external append-only log (e.g., WORM storage or a third-party transparency log).
4. **Local Simulated Object Storage Is Single-Instance / Dev-Only**
   - Production deployments must configure durable, private Azure Blob Storage (or equivalent) with RBAC Managed Identity access.
5. **Partial PDF Parsing & No Automated Binary Erasure**
   - Compressed (`FlateDecode`) or scanned image PDFs require OCR/decompression pipelines; BreachClock reports `partial` / `unsupported` warnings rather than claiming zero PII.
   - Automated row-level erasure works for CSV and array-JSON files; XLSX, DOCX, PDF, and non-array JSON files are honestly skipped and listed in `skippedUnsupportedFiles` for manual remediation.
6. **In-Process Scheduler**
   - The periodic reminder/checkpoint poller runs inside the web server process with an overlap guard and DB deduplication. Move to a dedicated queue/worker deployment (`Service Bus` + standalone worker) for horizontally scaled production workloads.
7. **Legal Counsel & External Penetration Test Required**
   - Draft templates in EN/TE/HI are machine-generated starting points, not legal advice. Complete qualified Indian DPDP counsel review and an independent external penetration test prior to production launch.
