import React, { useEffect, useState } from 'react';
import { ArrowLeft, Cookie, FileText, ShieldCheck, X } from 'lucide-react';

export type LegalTab = 'terms' | 'privacy' | 'cookies';

const COOKIE_DISMISS_KEY = 'bc_cookie_notice_ack_v1';

interface LegalModalProps {
  openTab: LegalTab | null;
  onClose: () => void;
  onChangeTab: (tab: LegalTab) => void;
}

export function LegalModal({ openTab, onClose, onChangeTab }: LegalModalProps) {
  const [tabHistory, setTabHistory] = useState<LegalTab[]>([]);

  useEffect(() => {
    if (!openTab) {
      setTabHistory([]);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openTab, onClose]);

  if (!openTab) return null;

  const handleSelectTab = (next: LegalTab) => {
    if (next === openTab) return;
    setTabHistory((prev) => [...prev, openTab]);
    onChangeTab(next);
  };

  const handleBack = () => {
    if (tabHistory.length > 0) {
      const prevTab = tabHistory[tabHistory.length - 1];
      setTabHistory((prev) => prev.slice(0, -1));
      onChangeTab(prevTab);
    } else {
      onClose();
    }
  };

  const prevLabel = tabHistory.length > 0 ? tabHistory[tabHistory.length - 1] : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-white/12 bg-[#0a0e16] text-stone-200 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBack}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1 text-[11px] font-medium text-stone-200 transition hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {prevLabel ? `Back to ${prevLabel.charAt(0).toUpperCase() + prevLabel.slice(1)}` : 'Back'}
            </button>
            <div className="flex items-center gap-2">
              {openTab === 'terms' && <FileText className="h-4 w-4 text-amber-400" aria-hidden="true" />}
              {openTab === 'privacy' && <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />}
              {openTab === 'cookies' && <Cookie className="h-4 w-4 text-sky-400" aria-hidden="true" />}
              <h2 id="legal-modal-title" className="text-sm font-semibold tracking-tight text-[#f4f1ea]">
                {openTab === 'terms'
                  ? 'Terms & Conditions'
                  : openTab === 'privacy'
                    ? 'Privacy Policy (DPDP-Aligned)'
                    : 'Cookie & Storage Notice'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal dialog"
            className="rounded-lg p-1.5 text-stone-400 transition hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-2 border-b border-white/[0.07] px-6 py-2.5 text-xs">
          {(
            [
              ['terms', 'Terms'],
              ['privacy', 'Privacy'],
              ['cookies', 'Cookies'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => handleSelectTab(id)}
              className={`rounded-full px-3.5 py-1.5 font-medium transition cursor-pointer ${
                openTab === id
                  ? 'bg-[#f4f1ea] text-[#06070a]'
                  : 'text-stone-400 hover:text-[#f4f1ea]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-6 py-5 text-xs leading-relaxed text-stone-300">
          {openTab === 'terms' && (
            <>
              <p className="text-stone-400">Effective Date: 20 December 2026</p>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">1. Decision-Support Only — Not Legal Advice</h3>
                <p>
                  BreachClock generates incident timelines, exposure checks, tamper-evident logs, and multilingual notification drafts (English, Telugu, Hindi) to assist human review under India&apos;s Digital Personal Data Protection Act, 2023 (DPDP Act). It does NOT constitute legal advice, compliance certification, or automatic regulatory filing with the Data Protection Board of India.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">2. Authorized Use & Security</h3>
                <p>
                  You may only scan, connect, or upload data sources that you own or are expressly authorized to inspect. Uploading executables, active HTML/SVG payloads, malware, or attempting cross-tenant access, credential stuffing, or denial-of-service is strictly prohibited and rate-limited.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">3. Demo Environment</h3>
                <p>
                  When <code className="text-stone-200">DEMO_MODE</code> is enabled, sample personas, buckets, and customer records are 100% synthetic. Do NOT upload real sensitive personal data into shared demo instances.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">4. Eligibility &amp; Authority</h3>
                <p>
                  Account creation requires that you are at least 18 years old and authorized to act on behalf of the business or organization registering the workspace. Explicit acceptance of these Terms and our Privacy Policy is timestamped and logged at registration.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">5. Limitation of Liability</h3>
                <p>
                  BreachClock is provided &ldquo;as is&rdquo; without warranties of merchantability, regulatory acceptance, or fitness for a particular purpose. Qualified legal counsel must review every draft before external dispatch.
                </p>
              </section>
            </>
          )}

          {openTab === 'privacy' && (
            <>
              <p className="text-stone-400">Effective Date: 20 December 2026 · Policy Version: 2026-12-20</p>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">1. Zero-Raw-PII Findings Architecture</h3>
                <p>
                  During discovery scans, BreachClock extracts structural counts, detector confidence reasons, masked previews, and keyed HMAC deduplication hashes. Raw Aadhaar, PAN, IFSC, UPI, mobile numbers, emails, bank accounts, and dates of birth are NOT persisted in scan finding records.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">2. Account Data, Consent &amp; Retention</h3>
                <p>
                  We process your sanitized business name, login email, salted bcrypt password hash, active session metadata, explicit consent timestamp/version, and tamper-evident Ed25519-signed audit entries solely for workspace authentication, multi-tenant isolation, and security auditing. Sessions expire automatically and are revoked immediately on logout.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">3. Your Rights &amp; Consent Withdrawal (DPDP Act, 2023)</h3>
                <p>
                  You may withdraw consent, request a copy/export of your workspace evidence pack, or request account erasure at any time. Inside the workspace you can export your full JSON evidence pack directly from the Evidence Ledger tab. For full tenant erasure or privacy grievances, contact the deployment&apos;s designated Grievance Officer (<code className="text-amber-300">[OPERATOR: publish real Grievance Officer name &amp; email before public commercial launch]</code>).
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">4. No Third-Party Trackers</h3>
                <p>
                  We do not embed advertising pixels, cross-site analytics SDKs, or third-party data brokers. All uploaded file processing stays within your server deployment boundary.
                </p>
              </section>
              <section className="space-y-1.5">
                <h3 className="font-semibold text-[#f4f1ea]">5. Infrastructure Security Boundary</h3>
                <p>
                  Application-layer controls enforce HttpOnly session cookies, CSRF origin validation, parameterized SQL, strict upload magic-byte verification, SSRF IP filtering, and proxy-aware rate limiting. Transport TLS 1.3 certificates, Cloud Armor WAF/DDoS, CDN caching, and live ClamAV malware scanning are configured at your cloud hosting edge per <code className="text-stone-200">infra/security/edge-hardening.md</code>.
                </p>
              </section>
            </>
          )}

          {openTab === 'cookies' && (
            <>
              <p className="text-stone-400">Strictly Necessary Cookies Only — Zero Advertising or Analytics</p>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-white/[0.04] text-stone-300">
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">Name</th>
                      <th className="px-3.5 py-2.5 font-semibold">Type</th>
                      <th className="px-3.5 py-2.5 font-semibold">Purpose</th>
                      <th className="px-3.5 py-2.5 font-semibold">Storage</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06] text-stone-400">
                    <tr>
                      <td className="px-3.5 py-2.5 font-mono text-amber-300">bc_session</td>
                      <td className="px-3.5 py-2.5">Essential</td>
                      <td className="px-3.5 py-2.5">
                        Maintains your revocable authenticated session. Never exposed to page JavaScript.
                      </td>
                      <td className="px-3.5 py-2.5 font-mono">HttpOnly · Secure* · SameSite</td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2.5 font-mono text-stone-200">{COOKIE_DISMISS_KEY}</td>
                      <td className="px-3.5 py-2.5">Preference</td>
                      <td className="px-3.5 py-2.5">
                        Remembers that you dismissed this cookie notice banner (stores boolean &ldquo;1&rdquo; only).
                      </td>
                      <td className="px-3.5 py-2.5 font-mono">localStorage</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-stone-500">
                *Secure &amp; Partitioned attributes are enforced on HTTPS and production deployments; Lax is used only on plain HTTP localhost development. JWT tokens are never persisted in localStorage or sessionStorage.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface CookieNoticeProps {
  onOpenPolicy: (tab: LegalTab) => void;
}

export function CookieNotice({ onOpenPolicy }: CookieNoticeProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(COOKIE_DISMISS_KEY) !== '1') {
        setVisible(true);
      }
    } catch {
      setVisible(true);
    }
  }, []);

  if (!visible) return null;

  const accept = () => {
    try {
      window.localStorage.setItem(COOKIE_DISMISS_KEY, '1');
    } catch {
      // Ignore storage denial in restricted iframes
    }
    setVisible(false);
  };

  return (
    <aside
      aria-label="Cookie notice"
      className="fixed bottom-4 left-4 right-4 z-40 mx-auto flex max-w-lg flex-col gap-3 rounded-2xl border border-white/12 bg-[#080c14]/92 px-5 py-4 text-xs text-stone-300 shadow-2xl sm:left-6 sm:right-auto sm:mx-0 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="leading-relaxed">
        <span className="font-semibold text-[#f4f1ea]">Strictly necessary cookies only.</span>{' '}
        No ads or tracking — one <code className="text-amber-300">HttpOnly</code> session cookie for secure login.{' '}
        <button
          type="button"
          onClick={() => onOpenPolicy('cookies')}
          className="underline decoration-white/30 underline-offset-2 text-stone-200 hover:text-amber-300 cursor-pointer"
        >
          Details
        </button>
      </div>
      <button
        type="button"
        onClick={accept}
        className="shrink-0 rounded-full bg-[#f4f1ea] px-4 py-1.5 text-[11px] font-semibold text-[#06070a] transition hover:bg-amber-400 cursor-pointer"
      >
        Understood
      </button>
    </aside>
  );
}
