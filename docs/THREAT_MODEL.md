# Threat Model

## Assets

- Tenant personal data discovery summaries (masked previews and keyed HMAC deduplication tokens — never raw PII)
- Tenant credentials, sessions, and encrypted Azure Blob connection secrets
- Hash-chained Ed25519 ledger events, checkpoints, and signing keys
- Incident timelines, multilingual draft notices, and data principal erasure receipts

## Trust Boundaries

1. **Browser Client <-> Express API**: Untrusted input, cookie authentication, CSRF boundary, rate limiting, strict Zod validation.
2. **Tenant A <-> Tenant B**: Every database query, storage prefix, ledger sequence, incident draft, and erasure job is strictly partitioned by server-derived `tenant_id`.
3. **API Server <-> External Network (Exposure Checks & Optional Azure OpenAI)**: Untrusted URLs and DNS rebinding risk. Enforced via `assertSafeExternalUrl` (`dns.lookup({ all: true })` + private/metadata IP block), manual redirects, strict stream-drain caps, and `*.openai.azure.com` allowlist.
4. **Uploaded Files / Blobs <-> Document Extractors**: Untrusted archive/XML/PDF input. Enforced via size/entry/compression-ratio limits, path traversal guards, XML DTD/ENTITY rejection, and honest `extractionStatus` reporting.
5. **Exported Evidence Pack <-> Offline Verifier**: Untrusted JSON file. Enforced via pure `textContent` rendering, strict CSP meta tag, canonical JSON/hex/ISO validation, and optional external SHA-256 fingerprint pinning.

## Out-of-Scope / Accepted Limitations

See [`LIMITATIONS.md`](LIMITATIONS.md) for threats requiring external infrastructure (HSM custody, off-platform transparency anchoring, real OTP verification, and OCR pipelines).
