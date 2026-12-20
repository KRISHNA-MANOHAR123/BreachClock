## Summary

Describe what changed and why.

## Checklist

- [ ] No real secrets, credentials, or `.env` files committed.
- [ ] All database queries are parameterized and scoped by server-derived `tenant_id`.
- [ ] Any new state-changing API endpoint enforces authentication, RBAC, and CSRF validation.
- [ ] No raw PII is persisted in findings, logs, drafts, or evidence exports.
- [ ] New external network calls validate host/IP after DNS resolution and restrict redirects.
- [ ] Automated tests cover happy paths and relevant security regressions (`npm test`).
- [ ] Typecheck and build succeed (`npm run lint && npm run build`).
- [ ] Documentation and `docs/LIMITATIONS.md` updated if feature status or security boundaries changed.
