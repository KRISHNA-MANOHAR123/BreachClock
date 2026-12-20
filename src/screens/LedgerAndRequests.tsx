import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, formatIst, type AuthUser } from '../api';

interface LedgerEntry {
  seq: number;
  ts: string;
  actor: string;
  event_type: string;
  payload: Record<string, unknown>;
  payload_hash: string;
  prev_hash: string;
  entry_hash: string;
}

interface CheckpointRow {
  id?: string;
  seq: number;
  entry_hash: string;
  created_at: string;
  reason?: string;
}

interface VerifyResponse {
  valid: boolean;
  entriesVerified: number;
  checkpointsVerified: number;
  hasSignedCheckpoints: boolean;
  trustAnchorVerified: boolean;
  keyFingerprints: string[];
  latestSeq: number;
  latestEntryHash: string | null;
  failedAtSeq?: number;
  failureCode?: string;
  reason?: string;
  warnings: string[];
}

export const EvidenceLedgerScreen: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointRow[]>([]);
  const [keyFingerprint, setKeyFingerprint] = useState<string | null>(null);
  const [expectedAnchorFp, setExpectedAnchorFp] = useState('');
  const [verification, setVerification] = useState<VerifyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{
        entries: LedgerEntry[];
        checkpoints: CheckpointRow[];
        publicKeyFingerprint: string | null;
      }>('/api/ledger');
      setEntries(res.entries);
      setCheckpoints(res.checkpoints);
      setKeyFingerprint(res.publicKeyFingerprint);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load ledger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const verify = async () => {
    setBusy(true);
    setErr(null);
    try {
      const qs = expectedAnchorFp.trim()
        ? `?expectedFingerprint=${encodeURIComponent(expectedAnchorFp.trim())}`
        : '';
      const res = await apiFetch<VerifyResponse>(`/api/ledger/verify${qs}`);
      setVerification(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  const signCheckpoint = async () => {
    setBusy(true);
    setErr(null);
    try {
      await apiFetch('/api/ledger/checkpoint', { method: 'POST' });
      await load();
      await verify();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Checkpoint signing failed');
    } finally {
      setBusy(false);
    }
  };

  const exportPack = async () => {
    setErr(null);
    try {
      const pack = await apiFetch('/api/ledger/export');
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `breachclock-evidence-pack-${user.tenantSlug}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Export failed');
    }
  };

  return (
    <div className="space-y-6">
      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
          {err}
        </div>
      )}

      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-white">
              <FileCheck2 className="h-5 w-5 text-indigo-400" aria-hidden="true" />
              Tamper-Evident BC1 Evidence Ledger
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Canonical JSON + SHA-256 hash chain + Ed25519 signed checkpoints. Not a blockchain — detects post-hoc edit, deletion, or truncation.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={verify}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Verify Chain &amp; Signatures
            </button>
            {user.role === 'owner' && (
              <button
                type="button"
                onClick={signCheckpoint}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-950/40 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-50"
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" /> Sign Checkpoint
              </button>
            )}
            <button
              type="button"
              onClick={exportPack}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-4 w-4" aria-hidden="true" /> Export Pack (.json)
            </button>
            <a
              href="/verifier.html"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-slate-800"
            >
              <ExternalLink className="h-4 w-4" aria-hidden="true" /> Offline Verifier
            </a>
          </div>
        </div>

        {/* Out-of-band key fingerprint & optional trust anchor input */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="font-semibold text-slate-300">Current Signing Public Key SHA-256 Fingerprint</div>
            <div className="mt-1 break-all font-mono text-[11px] text-indigo-300">
              {keyFingerprint ?? 'No signing key generated yet (sign a checkpoint first)'}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              Record this fingerprint out of band to detect full chain rewrites with a substituted key.
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <label htmlFor="trust-anchor-fp" className="block font-semibold text-slate-300 mb-1">
              Optional External Trust-Anchor Fingerprint (for Verify)
            </label>
            <input
              id="trust-anchor-fp"
              value={expectedAnchorFp}
              onChange={(e) => setExpectedAnchorFp(e.target.value)}
              placeholder="Paste out-of-band 64-hex SHA-256 fingerprint"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-white"
            />
          </div>
        </div>

        {verification && (
          <div
            role="status"
            className={`rounded-xl border p-4 text-xs ${
              verification.valid && verification.trustAnchorVerified
                ? 'border-emerald-500/50 bg-emerald-950/30 text-emerald-200'
                : verification.valid
                  ? 'border-amber-500/50 bg-amber-950/30 text-amber-200'
                  : 'border-rose-500 bg-rose-950/50 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 font-bold text-sm">
              {verification.valid ? (
                verification.trustAnchorVerified ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-amber-400" aria-hidden="true" />
                )
              ) : (
                <ShieldAlert className="h-5 w-5 text-rose-400" aria-hidden="true" />
              )}
              <span>
                {verification.valid
                  ? verification.trustAnchorVerified
                    ? 'VERIFIED — Hash Chain, Signatures & External Trust Anchor Intact'
                    : `INTERNALLY VALID — ${verification.entriesVerified} entries, ${verification.checkpointsVerified} checkpoint(s)`
                  : `TAMPER DETECTED — ${verification.failureCode} at #${verification.failedAtSeq ?? '?'}`}
              </span>
            </div>
            {verification.reason && <div className="mt-1">{verification.reason}</div>}
            {verification.warnings.length > 0 && (
              <ul className="mt-2 list-disc pl-5 space-y-0.5 opacity-90">
                {verification.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Signed Checkpoints */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <h3 className="text-sm font-bold text-white mb-3">
          Ed25519 Signed Checkpoints ({checkpoints.length})
        </h3>
        {checkpoints.length === 0 ? (
          <div className="text-xs text-amber-300">
            0 signed checkpoints yet. Sign a checkpoint to anchor the current chain tail.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            {checkpoints.map((cp, idx) => (
              <div key={cp.id ?? idx} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="font-mono font-bold text-emerald-400">Seq #{cp.seq}</div>
                <div className="truncate font-mono text-[11px] text-slate-400" title={cp.entry_hash}>
                  {cp.entry_hash.slice(0, 24)}…
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {cp.reason ?? 'checkpoint'} • {formatIst(cp.created_at)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Ledger Entries */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <h3 className="text-sm font-bold text-white mb-3">
          Append-Only Entries ({entries.length})
        </h3>
        {loading ? (
          <div className="text-xs text-slate-400">Loading ledger entries...</div>
        ) : entries.length === 0 ? (
          <div className="text-xs text-slate-400">No ledger entries recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-semibold">#</th>
                  <th className="py-2 pr-3 font-semibold">Event</th>
                  <th className="py-2 pr-3 font-semibold">Actor</th>
                  <th className="py-2 pr-3 font-semibold">Timestamp (IST)</th>
                  <th className="py-2 font-semibold">Entry Hash (SHA-256)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                {entries.map((e) => (
                  <tr key={e.seq} className="hover:bg-slate-800/40">
                    <td className="py-2 pr-3 text-slate-400">{e.seq}</td>
                    <td className="py-2 pr-3 font-sans font-semibold text-indigo-300">{e.event_type}</td>
                    <td className="py-2 pr-3 font-sans text-slate-300">{e.actor}</td>
                    <td className="py-2 pr-3 text-slate-400">{formatIst(e.ts)}</td>
                    <td className="py-2 text-slate-300" title={e.entry_hash}>
                      {e.entry_hash.slice(0, 20)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

interface DataRequestRow {
  id: string;
  requester_name: string;
  identifier_type: string;
  requester_identifier_masked: string;
  identity_verified: boolean;
  kind: 'ACCESS' | 'ERASURE';
  state: string;
  retention_checked: boolean;
  due_at: string;
  receipt_json: {
    totalRecordsMatchedOrRemoved?: number;
    beforeAfterCountsSha256?: string;
    ledgerEntryHash?: string;
    skippedUnsupportedFiles?: string[];
    scopeDisclaimer?: string;
  } | null;
  created_at: string;
}

export const RequestsScreen: React.FC<{ user: AuthUser; demoMode: boolean }> = ({
  user,
  demoMode,
}) => {
  const [requests, setRequests] = useState<DataRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [requesterName, setRequesterName] = useState('');
  const [identifierValue, setIdentifierValue] = useState('');
  const [kind, setKind] = useState<'ACCESS' | 'ERASURE'>('ERASURE');
  // Security improvement: NEVER pre-check identity acknowledgement
  const [otpConfirmed, setOtpConfirmed] = useState(false);
  const [retentionCheckedIds, setRetentionCheckedIds] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{ requests: DataRequestRow[] }>('/api/requests');
      setRequests(res.requests);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const submitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    if (!otpConfirmed) {
      setErr('Please confirm the demo simulation acknowledgement checkbox first.');
      return;
    }
    try {
      const created = await apiFetch<{ maskedIdentifier: string }>('/api/requests', {
        method: 'POST',
        body: JSON.stringify({
          tenantSlug: user.tenantSlug,
          requesterName: requesterName.trim(),
          identifierValue: identifierValue.trim(),
          kind,
          otpConfirmed,
        }),
      });
      setRequesterName('');
      setIdentifierValue('');
      setOtpConfirmed(false);
      setMsg(
        `Simulated ${kind} request logged for ${created.maskedIdentifier} (recorded as identityVerified=false — demo only).`
      );
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to submit request');
    }
  };

  const fulfill = async (reqId: string) => {
    setErr(null);
    setMsg(null);
    try {
      await apiFetch(`/api/requests/${reqId}/fulfill`, {
        method: 'POST',
        body: JSON.stringify({ retentionChecked: Boolean(retentionCheckedIds[reqId]) }),
      });
      setMsg('Request fulfilled with SHA-256 verifiable receipt anchored in BC1 ledger.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Fulfillment failed');
    }
  };

  return (
    <div className="space-y-6">
      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
          {err}
        </div>
      )}
      {msg && (
        <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-4 text-sm text-emerald-200">
          {msg}
        </div>
      )}

      {/* Intake Form */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <div className="flex items-center gap-2 text-base font-bold text-white">
          <UserCheck className="h-5 w-5 text-indigo-400" aria-hidden="true" />
          <span>Data-Principal Access / Erasure Intake</span>
        </div>
        {!demoMode ? (
          <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 text-xs text-amber-200">
            Public intake is disabled in production because no live OTP/email verification provider is configured on this server. Real requests must be verified out of band before fulfillment.
          </div>
        ) : (
          <>
            <p className="mt-1 text-xs text-amber-300">
              Demo Mode only: no real OTP is sent. Submissions are explicitly stored as <code>identity_verified = false</code> so demo intake never fakes verified identity.
            </p>
            <form onSubmit={submitRequest} className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-4 text-xs">
              <div>
                <label htmlFor="req-name" className="block mb-1 text-slate-300">Requester Name</label>
                <input
                  id="req-name"
                  required
                  value={requesterName}
                  onChange={(e) => setRequesterName(e.target.value)}
                  placeholder="Synthetic Customer"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="req-ident" className="block mb-1 text-slate-300">Email or Indian Mobile</label>
                <input
                  id="req-ident"
                  required
                  value={identifierValue}
                  onChange={(e) => setIdentifierValue(e.target.value)}
                  placeholder="name@synthetic-demo.invalid"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="req-kind" className="block mb-1 text-slate-300">Request Kind</label>
                <select
                  id="req-kind"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as 'ACCESS' | 'ERASURE')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                >
                  <option value="ERASURE">ERASURE</option>
                  <option value="ACCESS">ACCESS</option>
                </select>
              </div>
              <div className="flex flex-col justify-end">
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-500"
                >
                  Submit Demo Request
                </button>
              </div>
              <label className="md:col-span-4 flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={otpConfirmed}
                  onChange={(e) => setOtpConfirmed(e.target.checked)}
                />
                <span>
                  I acknowledge this is a <strong>synthetic demo simulation</strong> (not real OTP identity verification).
                </span>
              </label>
            </form>
          </>
        )}
      </div>

      {/* Queue */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <h3 className="text-base font-bold text-white mb-4">Request Queue ({requests.length})</h3>
        {loading ? (
          <div className="text-xs text-slate-400">Loading requests...</div>
        ) : requests.length === 0 ? (
          <div className="text-xs text-slate-400">No requests submitted yet.</div>
        ) : (
          <div className="space-y-3">
            {requests.map((r) => (
              <div key={r.id} className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-white">{r.requester_name}</span>{' '}
                    <span className="font-mono text-amber-300">{r.requester_identifier_masked}</span>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {r.kind} • State: <strong>{r.state}</strong> • Verified:{' '}
                      <span className={r.identity_verified ? 'text-emerald-400' : 'text-amber-300'}>
                        {r.identity_verified ? 'Yes' : 'Unverified (Demo)'}
                      </span>{' '}
                      • Due: {formatIst(r.due_at)}
                    </div>
                  </div>
                  {r.state !== 'COMPLETED' && user.role === 'owner' && (
                    <div className="flex flex-wrap items-center gap-3">
                      {r.kind === 'ERASURE' && (
                        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(retentionCheckedIds[r.id])}
                            onChange={(e) =>
                              setRetentionCheckedIds((prev) => ({
                                ...prev,
                                [r.id]: e.target.checked,
                              }))
                            }
                          />
                          Statutory retention checked
                        </label>
                      )}
                      <button
                        type="button"
                        onClick={() => void fulfill(r.id)}
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-600"
                      >
                        Fulfill &amp; Issue Receipt
                      </button>
                    </div>
                  )}
                </div>

                {r.receipt_json && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-[11px] text-emerald-200 space-y-1">
                    <div>
                      <strong>Receipt Verified:</strong> {r.receipt_json.totalRecordsMatchedOrRemoved ?? 0} row(s) affected • Digest:{' '}
                      <code className="text-emerald-300">{r.receipt_json.beforeAfterCountsSha256?.slice(0, 20)}…</code>
                    </div>
                    {r.receipt_json.skippedUnsupportedFiles &&
                      r.receipt_json.skippedUnsupportedFiles.length > 0 && (
                        <div className="text-amber-300">
                          <strong>Manual Review Required (Unsupported Formats):</strong>{' '}
                          {r.receipt_json.skippedUnsupportedFiles.join(' | ')}
                        </div>
                      )}
                    {r.receipt_json.scopeDisclaimer && (
                      <div className="text-slate-400">{r.receipt_json.scopeDisclaimer}</div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
