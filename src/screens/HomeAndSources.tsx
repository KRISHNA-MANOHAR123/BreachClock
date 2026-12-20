import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  Upload,
  Cloud,
  Play,
  FileUp,
  AlertTriangle,
  ShieldCheck,
  BarChart3,
  Mail,
} from 'lucide-react';
import { apiFetch, formatIst, type AuthUser } from '../api';

interface ReadinessCheck {
  id: string;
  label: string;
  howMeasured: string;
  passed: boolean;
  detail: string;
}

interface ReadinessResponse {
  disclaimer: string;
  scorePct: number;
  passedCount: number;
  totalChecks: number;
  dpdpEffectiveDateIst: string;
  daysToEffectiveDate: number;
  openIncidentsCount: number;
  lastScanFinishedAt: string | null;
  lastScanCoveragePct: number;
  checks: ReadinessCheck[];
}

interface BenchmarkMetric {
  dataType: string;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

interface BenchmarkReport {
  notice: string;
  totalSamples: number;
  positiveSamples: number;
  trickyNegativeSamples: number;
  durationMs: number;
  metrics: BenchmarkMetric[];
}

export const HomeScreen: React.FC<{
  user: AuthUser;
  onNavigate: (tab: string) => void;
}> = ({ user, onNavigate }) => {
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkReport | null>(null);
  const [contactInput, setContactInput] = useState(user.contactEmail ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const [r, b] = await Promise.all([
        apiFetch<ReadinessResponse>('/api/readiness'),
        apiFetch<BenchmarkReport>('/api/benchmark'),
      ]);
      setReadiness(r);
      setBenchmark(b);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load readiness dashboard');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const saveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    setNotice(null);
    try {
      const updated = await apiFetch<ReadinessResponse>('/api/tenant/settings', {
        method: 'PATCH',
        body: JSON.stringify({ contactEmail: contactInput.trim(), markRunbookReviewed: true }),
      });
      setReadiness(updated);
      setNotice('Privacy contact email saved and runbook marked reviewed.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save contact settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
          {err}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-4 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {!readiness ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-32 animate-pulse rounded-2xl border border-slate-800 bg-slate-900" />
          ))}
        </div>
      ) : (
        <>
          {/* Hero KPI Strip */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                DPDP Operational Deadline
              </div>
              <div className="mt-2 font-mono tabular-nums text-3xl font-bold text-indigo-300">
                {readiness.daysToEffectiveDate} days
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Until <strong className="text-slate-200">{readiness.dpdpEffectiveDateIst}</strong> (Indian DPDP Rules commencement)
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Readiness Indicators
              </div>
              <div className="mt-2 font-mono tabular-nums text-3xl font-bold text-white">
                {readiness.passedCount} / {readiness.totalChecks}
                <span className="ml-2 text-lg font-semibold text-emerald-400">
                  ({readiness.scorePct}%)
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Last scan coverage:{' '}
                <span className="font-mono tabular-nums text-slate-200">
                  {readiness.lastScanCoveragePct}%
                </span>
              </div>
            </div>

            <div
              className={`rounded-2xl border p-5 ${
                readiness.openIncidentsCount > 0
                  ? 'border-rose-500/70 bg-rose-950/35'
                  : 'border-slate-800 bg-slate-900'
              }`}
            >
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Active 72-Hour Incidents
              </div>
              <div
                className={`mt-2 font-mono tabular-nums text-3xl font-bold ${
                  readiness.openIncidentsCount > 0 ? 'text-rose-300' : 'text-emerald-400'
                }`}
              >
                {readiness.openIncidentsCount}
              </div>
              <button
                type="button"
                onClick={() => onNavigate(readiness.openIncidentsCount > 0 ? 'incidents' : 'exposure')}
                className="mt-2 text-xs font-semibold text-indigo-300 hover:text-indigo-200 underline underline-offset-2"
              >
                {readiness.openIncidentsCount > 0
                  ? 'Open 72h Breach Clock & Drafts →'
                  : 'Inspect Exposure Proof →'}
              </button>
            </div>
          </div>

          {/* Disclaimer */}
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" aria-hidden="true" />
            <span>{readiness.disclaimer}</span>
          </div>

          {/* Readiness Checklist */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-indigo-400" aria-hidden="true" />
                <h2 className="text-base font-bold text-white">8-Point DPDP Safeguard Checklist</h2>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('sources')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Upload / Connect Data
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {readiness.checks.map((c) => (
                <div
                  key={c.id}
                  className="flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5"
                >
                  {c.passed ? (
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400 mt-0.5" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-5 w-5 shrink-0 text-rose-400 mt-0.5" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-100">{c.label}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{c.detail}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Measured: {c.howMeasured}</div>
                  </div>
                </div>
              ))}
            </div>

            {user.role === 'owner' && (
              <form
                onSubmit={saveContact}
                className="mt-5 flex flex-wrap items-end gap-3 border-t border-slate-800 pt-4 text-xs"
              >
                <div className="flex-1 min-w-[220px]">
                  <label htmlFor="privacy-contact-email" className="mb-1 flex items-center gap-1.5 font-semibold text-slate-300">
                    <Mail className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                    Published Privacy / Grievance Contact Email
                  </label>
                  <input
                    id="privacy-contact-email"
                    type="email"
                    required
                    value={contactInput}
                    onChange={(e) => setContactInput(e.target.value)}
                    placeholder="privacy@your-business.in"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Contact & Mark Runbook Reviewed'}
                </button>
              </form>
            )}
          </div>
        </>
      )}

      {/* Live Detector Benchmark */}
      {benchmark && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-sky-400" aria-hidden="true" />
              <h2 className="text-base font-bold text-white">Live Deterministic Detector Benchmark</h2>
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-400">
              {benchmark.totalSamples} labelled samples ({benchmark.positiveSamples} positive / {benchmark.trickyNegativeSamples} tricky negative) • {benchmark.durationMs} ms
            </div>
          </div>
          <p className="text-xs text-slate-400 mb-3">{benchmark.notice}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-semibold">Identifier Type</th>
                  <th className="py-2 pr-3 text-right font-semibold">TP</th>
                  <th className="py-2 pr-3 text-right font-semibold">FP</th>
                  <th className="py-2 pr-3 text-right font-semibold">FN</th>
                  <th className="py-2 pr-3 text-right font-semibold">Precision</th>
                  <th className="py-2 pr-3 text-right font-semibold">Recall</th>
                  <th className="py-2 text-right font-semibold">F1</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                {benchmark.metrics.map((m) => (
                  <tr key={m.dataType} className="hover:bg-slate-800/40">
                    <td className="py-2 pr-3 font-sans font-medium text-slate-200">{m.dataType}</td>
                    <td className="py-2 pr-3 text-right text-emerald-400">{m.truePositives}</td>
                    <td className="py-2 pr-3 text-right text-rose-300">{m.falsePositives}</td>
                    <td className="py-2 pr-3 text-right text-amber-300">{m.falseNegatives}</td>
                    <td className="py-2 pr-3 text-right text-white">{(m.precision * 100).toFixed(1)}%</td>
                    <td className="py-2 pr-3 text-right text-white">{(m.recall * 100).toFixed(1)}%</td>
                    <td className="py-2 text-right text-indigo-300">{(m.f1 * 100).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

interface SourceRow {
  id: string;
  kind: string;
  display_name: string;
  created_at: string;
  last_scan_status: string | null;
  last_coverage_pct: string | null;
  last_scanned_at: string | null;
  last_warnings_json: string[] | string | null;
  asset_count: number;
}

const ALLOWED_EXTS = ['.csv', '.tsv', '.xlsx', '.docx', '.pdf', '.json', '.txt'];
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const SourcesScreen: React.FC<{
  user: AuthUser;
  demoMode: boolean;
  onScanComplete: () => void;
}> = ({ user, demoMode, onScanComplete }) => {
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const [kind, setKind] = useState<'azure_blob' | 'local_bucket'>(
    demoMode ? 'local_bucket' : 'azure_blob'
  );
  const [displayName, setDisplayName] = useState('');
  const [containerName, setContainerName] = useState('');
  const [accountUrl, setAccountUrl] = useState('');
  const [sasToken, setSasToken] = useState('');
  const [connectionString, setConnectionString] = useState('');

  const load = async () => {
    try {
      const res = await apiFetch<{ sources: SourceRow[] }>('/api/sources');
      setSources(res.sources);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load sources');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr(null);
    setMsg(null);
    setWarnings([]);

    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setErr(`Unsupported file type. Allowed: ${ALLOWED_EXTS.join(', ')}`);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErr('File exceeds the 10 MB per-file upload limit.');
      return;
    }

    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<{
        filename: string;
        scan: { findingsCount: number; coveragePct: number; warnings?: string[] };
      }>('/api/sources/upload', { method: 'POST', body: fd });
      setMsg(
        `Scanned "${res.filename}" — ${res.scan.findingsCount} finding groups detected (${res.scan.coveragePct}% coverage).`
      );
      setWarnings(res.scan.warnings ?? []);
      await load();
      onScanComplete();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Upload scan failed');
    } finally {
      setUploading(false);
    }
  };

  const triggerScan = async (sourceId: string) => {
    setBusyId(sourceId);
    setErr(null);
    setMsg(null);
    setWarnings([]);
    try {
      const res = await apiFetch<{
        filesScanned: number;
        findingsCount: number;
        coveragePct: number;
        warnings?: string[];
      }>(`/api/sources/${sourceId}/scan`, { method: 'POST' });
      setMsg(
        `Scan complete: ${res.filesScanned} file(s), ${res.findingsCount} finding groups (${res.coveragePct}% coverage).`
      );
      setWarnings(res.warnings ?? []);
      await load();
      onScanComplete();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleConnectSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      await apiFetch('/api/sources', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          displayName,
          containerOrBucket: containerName,
          accountUrl: accountUrl.trim() || undefined,
          sasToken: sasToken.trim() || undefined,
          connectionString: connectionString.trim() || undefined,
        }),
      });
      setDisplayName('');
      setContainerName('');
      setAccountUrl('');
      setSasToken('');
      setConnectionString('');
      setMsg('Storage source connected and credentials encrypted with AES-256-GCM AAD vault.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to connect source');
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
      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 text-xs text-amber-200">
          <div className="font-bold mb-1">Extraction / Coverage Warnings:</div>
          <ul className="list-disc pl-5 space-y-0.5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <FileUp className="h-5 w-5 text-indigo-400" aria-hidden="true" />
            <span>Quick Upload &amp; Deterministic Scan</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Upload customer spreadsheets or KYC documents. BreachClock validates Verhoeff &amp; format checksums and stores only counts, masked samples, and salted hashes.
          </p>
          <label className="mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 p-8 hover:border-indigo-500 transition">
            <span className="text-sm font-semibold text-indigo-300">
              {uploading ? 'Scanning uploaded file...' : 'Click to choose CSV, XLSX, DOCX, PDF, JSON, or TXT'}
            </span>
            <span className="mt-1 text-xs text-slate-500">Max 10 MB per file • 100 MB tenant quota • Honest coverage reported</span>
            <input
              type="file"
              accept={ALLOWED_EXTS.join(',')}
              onChange={handleUpload}
              disabled={uploading}
              className="hidden"
            />
          </label>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <Cloud className="h-5 w-5 text-sky-400" aria-hidden="true" />
            <span>Connect Cloud Object Storage</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Credentials are stored in Key Vault / AES-256-GCM row-bound AAD vault. Custom endpoint overrides are blocked to prevent SSRF.
          </p>
          {user.role !== 'owner' ? (
            <div className="mt-4 rounded-lg bg-slate-950 p-4 text-xs text-slate-400">
              Only users with the <code>owner</code> role can connect new cloud storage credentials.
            </div>
          ) : (
            <form onSubmit={handleConnectSource} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="src-provider" className="text-slate-300 block mb-1">Provider</label>
                  <select
                    id="src-provider"
                    value={kind}
                    onChange={(e) => setKind(e.target.value as 'azure_blob' | 'local_bucket')}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="azure_blob">Azure Blob Storage</option>
                    {demoMode && <option value="local_bucket">Local Simulated Bucket (Demo)</option>}
                  </select>
                </div>
                <div>
                  <label htmlFor="src-container" className="text-slate-300 block mb-1">Container / Bucket Name</label>
                  <input
                    id="src-container"
                    required
                    value={containerName}
                    onChange={(e) => setContainerName(e.target.value)}
                    placeholder="customer-exports"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="src-display" className="text-slate-300 block mb-1">Display Label</label>
                <input
                  id="src-display"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Salon Appointments Cloud Backup"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              {kind === 'azure_blob' && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    aria-label="Azure Blob Account URL"
                    value={accountUrl}
                    onChange={(e) => setAccountUrl(e.target.value)}
                    placeholder="https://<account>.blob.core.windows.net"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                  <input
                    aria-label="Read-only SAS Token"
                    type="password"
                    value={sasToken}
                    onChange={(e) => setSasToken(e.target.value)}
                    placeholder="Read-only SAS (?sv=...)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                  <input
                    aria-label="Azure Storage Connection String"
                    type="password"
                    value={connectionString}
                    onChange={(e) => setConnectionString(e.target.value)}
                    placeholder="Or Azure Storage Connection String (encrypted at rest)"
                    className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
              )}
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-500"
              >
                Connect Storage Source
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <h3 className="text-base font-bold text-white mb-4">Connected Storage Sources</h3>
        {loading ? (
          <div className="text-sm text-slate-400">Loading sources...</div>
        ) : sources.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center text-sm text-slate-400">
            No storage sources connected yet. Upload a CSV/XLSX/DOCX/PDF file above or connect Azure Blob Storage.
          </div>
        ) : (
          <div className="space-y-3">
            {sources.map((s) => {
              const rowWarnings: string[] = Array.isArray(s.last_warnings_json)
                ? s.last_warnings_json
                : [];
              return (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{s.display_name}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                        {s.kind}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      Assets: <strong className="text-slate-200 tabular-nums">{s.asset_count}</strong> • Last scan:{' '}
                      {s.last_scanned_at ? formatIst(s.last_scanned_at) : 'Never'} • Status:{' '}
                      <span className="text-emerald-400 font-semibold">{s.last_scan_status ?? 'PENDING'}</span>
                    </div>
                    {rowWarnings.length > 0 && (
                      <div className="mt-1 text-[11px] text-amber-300">
                        {rowWarnings.length} extraction warning(s) recorded on last scan.
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <div className="text-xs text-slate-400">Scan Coverage</div>
                      <div className="font-mono tabular-nums text-sm font-bold text-emerald-400">
                        {s.last_coverage_pct ? `${s.last_coverage_pct}%` : '—'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => triggerScan(s.id)}
                      disabled={busyId === s.id}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      {busyId === s.id ? 'Scanning...' : 'Scan Now'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
