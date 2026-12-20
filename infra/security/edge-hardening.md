# Edge, Network, TLS, WAF, DDoS & Malware-Scanning Runbook

Application code enforces authentication, authorization, CSRF, SSRF, SQL parameterization, input/upload validation, CSP/security headers, and rate limiting. The controls below operate **at the cloud edge / infrastructure layer** and cannot be simulated inside Express—enable them before serving real production traffic.

## 1. SSL / TLS Certificates & HSTS
- Terminate HTTPS using a managed TLS 1.2 / 1.3 certificate (Google Cloud Certificate Manager, Azure Managed Certificates, or Cloudflare Universal/Advanced SSL).
- Redirect all HTTP (`80`) requests to HTTPS (`443`).
- Keep `NODE_ENV=production` so BreachClock emits `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `frame-ancestors 'none'`, `X-Frame-Options: SAMEORIGIN`, and `Secure` `HttpOnly` cookies.

## 2. Google Cloud Armor (WAF & DDoS Protection)
Apply a Cloud Armor policy to your external HTTPS Load Balancer backend service:

```bash
gcloud compute security-policies create breachclock-waf \
  --description="WAF, OWASP CRS, and DDoS rate limits for BreachClock"

# Block common SQLi, XSS, LFI, RCE, and protocol attacks (OWASP ModSecurity CRS)
gcloud compute security-policies rules create 1000 \
  --security-policy=breachclock-waf \
  --expression="evaluatePreconfiguredExpr('sqli-v33-stable') || evaluatePreconfiguredExpr('xss-v33-stable') || evaluatePreconfiguredExpr('lfi-v33-stable') || evaluatePreconfiguredExpr('rce-v33-stable')" \
  --action=deny-403

# Edge rate limit: 120 requests/min per IP before hitting Node.js
gcloud compute security-policies rules create 2000 \
  --security-policy=breachclock-waf \
  --src-ip-ranges="*" \
  --action=rate-based-ban \
  --rate-limit-threshold-count=120 \
  --rate-limit-threshold-interval-sec=60 \
  --ban-duration-sec=600 \
  --conform-action=allow \
  --exceed-action=deny-429 \
  --enforce-on-key=IP
```

Also enable **Cloud Armor Adaptive Protection** for automated L7 DDoS anomaly mitigation.

## 3. Content Delivery Network (CDN)
- Cache immutable fingerprinted assets (`/assets/*`, `/src/assets/images/*`) with `Cache-Control: public, max-age=31536000, immutable`.
- **Bypass CDN cache completely** for `/api/*`, `/auth/*`, and cookies (`Cache-Control: private, no-store`).

## 4. Malware Scanning Sidecar (ClamAV / Defender)
BreachClock performs strict extension allowlisting, double-extension blocking, container magic-byte checks, ZIP-bomb ratio caps, and XML DTD/ENTITY rejection inside `server/security.ts` and `src/lib/cloud/extractors.ts`. It does **not** fake antivirus scanning. For production malware scanning:
- Deploy a private `clamav/clamav` sidecar container (or Azure Defender for Storage malware scanning).
- Stream uploaded buffers to `clamd` (`INSTREAM` TCP 3310) before calling `startAndExecuteScan`, failing closed if the scanner is unreachable.

## 5. Automated Dependency & Vulnerability Maintenance
- Weekly Dependabot PRs are configured in `.github/dependabot.yml`.
- GitHub Actions CI runs `bun audit` (or `npm audit --audit-level=high`) on every push and PR.
- GitHub CodeQL (`security-extended`) runs weekly and on every push to `main`.
