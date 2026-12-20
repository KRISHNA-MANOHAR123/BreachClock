# Contributing to BreachClock

Thank you for helping strengthen BreachClock!

## Before Opening a Pull Request

1. Never commit `.env` files, real personal identifiers, cloud keys, or raw customer exports. All tests and fixtures must use 100% synthetic data (`.invalid` domains and generated checksum-valid fixtures).
2. Add or update automated tests in `tests/` for every bug fix, detector rule, or security safeguard.
3. Run:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
4. Preserve honest disclaimers: BreachClock is **not legal advice**, **not compliance certification**, and does **not auto-file** with the Data Protection Board of India.
5. Security changes must follow the threat model in `docs/THREAT_MODEL.md` and update `docs/SECURITY_REVIEW.md`.
