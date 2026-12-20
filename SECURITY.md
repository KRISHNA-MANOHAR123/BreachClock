# Security Policy

Please report security vulnerabilities privately through GitHub: **Security tab -> Report a vulnerability**. Do not open a public issue for undisclosed vulnerabilities.

Include the affected file or endpoint, minimal steps to reproduce, and potential impact. Expect an acknowledgement within a few business days.

## Safe Deployment Requirements

- Set `NODE_ENV=production` and `DEMO_MODE=false`.
- Provide strong random values for `JWT_SECRET` (32+ chars), `MASTER_ENCRYPTION_KEY_HEX` (64 hex chars / 32 bytes), and `DEDUP_PEPPER` (32+ chars). The server refuses to boot in production otherwise.
- Configure `TRUST_PROXY` explicitly only when behind a confirmed reverse proxy hop count (e.g. `1`), and set `CORS_ORIGINS` to your exact frontend origin(s).
- Public data-principal intake (`POST /api/requests`) returns `501` outside demo mode until a real OTP/email identity-verification provider is integrated.
- Record each tenant's Ed25519 signing key SHA-256 fingerprint out of band and pass `--fingerprint` (CLI) or enter it in `/verifier.html` when auditing exported evidence packs.

## Key Rotation & Backup

- Back up `MASTER_ENCRYPTION_KEY_HEX` and `DEDUP_PEPPER` in an encrypted vault / HSM separate from PostgreSQL backups. Losing `MASTER_ENCRYPTION_KEY_HEX` prevents decrypting rows in `secrets_vault`.
- When rotating `JWT_SECRET`, all active sessions are invalidated immediately; revoke rows in `sessions` for targeted logout/compromise.
- All bundled credentials and sample records are 100% synthetic and strictly for local demos.
