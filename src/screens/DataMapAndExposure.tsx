import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  Lock,
  Globe,
  Search,
  Database,
} from 'lucide-react';
import { apiFetch, formatIst } from '../api';

interface SummaryByType {
  dataType: string;
  sensitivity: string;
  totalRecords: number;
  fileCount: number;
}

interface FindingRow {
  id: string;
  data_type: string;
  sensitivity: string;
  count: number;
  unique_count: number;
  location: string;
  masked_sample: string;
  confidence: string;
  reason: string;
  asset_path: string;
  asset_size: number;
  source_id: string;
  source_name: string;
  source_kind: string;
}

const badgeColor = (s: string) =>
  s === 'CRITICAL'
    ? 'border-rose-500/40 bg-rose-950/60 text-rose-200'
    : s === 'HIGH'
      ? 'border-amber-500/40 bg-amber-950/60 text-amber-200'
      : s === 'MEDIUM'
        ? 'border-sky-500/40 bg-sky-950/60 text-sky-200'
        : 'border-slate-700 bg-slate-900 text-slate-300';

export const DataMapScreen: React.FC = () => {
  const [summary, setSummary] = useState<SummaryByType[]>([]);
  const [findings, setFindings] = useState<FindingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [sensFilter, setSensFilter] = useState('ALL');

  const load = async () => {
    try {
      const res = await apiFetch<{ summaryByType: SummaryByType[]; findings: FindingRow[] }>(
        '/api/inventory'
      );
      setSummary(res.summaryByType);
      setFindings(res.findings);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load data map');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return findings.filter((f) => {
      if (typeFilter !== 'ALL' && f.data_type !== typeFilter) return false;
      if (sensFilter !== 'ALL' && f.sensitivity !== sensFilter) return false;
      if (!q) return true;
      return (
        f.data_type.toLowerCase().includes(q) ||
        f.asset_path.toLowerCase().includes(q) ||
        f.location.toLowerCase().includes(q) ||
        f.reason.toLowerCase().includes(q)
      );
    });
  }, [findings, query, typeFilter, sensFilter]);

  return (
    <div className="space-y-6">
      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
          {err}
        </div>
      )}

      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-white">Privacy-by-Design Personal Data Map</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Zero raw PII values are stored in the BreachClock database — only aggregate counts, masked samples, and tenant-salted HMAC hashes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
          </button>
        </div>

        {summary.length > 0 && (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {summary.map((s) => (
              <button
                type="button"
                key={s.dataType}
                onClick={() => setTypeFilter(typeFilter === s.dataType ? 'ALL' : s.dataType)}
                className={`rounded-xl border p-3 text-left transition ${
                  typeFilter === s.dataType
                    ? 'border-indigo-500 bg-indigo-950/40'
                    : 'border-slate-800 bg-slate-950/70 hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-200">{s.dataType}</span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeColor(s.sensitivity)}`}>
                    {s.sensitivity}
                  </span>
                </div>
                <div className="mt-1.5 font-mono tabular-nums text-xl font-bold text-white">
                  {s.totalRecords}
                </div>
                <div className="text-[11px] text-slate-400 tabular-nums">
                  across {s.fileCount} file(s)
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" aria-hidden="true" />
            <input
              aria-label="Filter findings by file, column, or reason"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by file, column, data type, or detection reason..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-white"
            />
          </div>
          <select
            aria-label="Filter by sensitivity"
            value={sensFilter}
            onChange={(e) => setSensFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value="ALL">All Sensitivities</option>
            <option value="CRITICAL">CRITICAL</option>
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
          {(typeFilter !== 'ALL' || sensFilter !== 'ALL' || query) && (
            <button
              type="button"
              onClick={() => {
                setTypeFilter('ALL');
                setSensFilter('ALL');
                setQuery('');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-950/40 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/50 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to All Data
            </button>
          )}
        </div>

        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 animate-pulse rounded bg-slate-800/60" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-10 text-center">
            <Database className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
            <div className="text-sm font-semibold text-slate-300">No findings match the current view</div>
            <div className="mt-1 text-xs text-slate-500">
              Upload a file or run a scan from the Sources tab to populate your tenant inventory.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-semibold">Type</th>
                  <th className="py-2 pr-3 font-semibold">Sensitivity</th>
                  <th className="py-2 pr-3 font-semibold">Count (Uniq)</th>
                  <th className="py-2 pr-3 font-semibold">Masked Sample</th>
                  <th className="py-2 pr-3 font-semibold">Location</th>
                  <th className="py-2 pr-3 font-semibold">Confidence</th>
                  <th className="py-2 font-semibold">Detection Basis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filtered.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-800/40">
                    <td className="py-2.5 pr-3 font-bold text-slate-100">{f.data_type}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeColor(f.sensitivity)}`}>
                        {f.sensitivity}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums font-semibold text-white">
                      {f.count}{' '}
                      <span className="text-slate-400 font-normal">({f.unique_count} uniq)</span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-amber-300">{f.masked_sample}</td>
                    <td className="py-2.5 pr-3 text-slate-300">
                      <div className="font-medium text-slate-200">{f.asset_path}</div>
                      <div className="font-mono text-[11px] text-slate-400">{f.location}</div>
                    </td>
                    <td className="py-2.5 pr-3 font-semibold text-emerald-400">{f.confidence}</td>
                    <td className="py-2.5 text-slate-400 max-w-xs">{f.reason}</td>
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

interface ExposureSource {
  source_id: string;
  source_name: string;
  source_kind: string;
  config_public: boolean | null;
  public_access_level: string | null;
  sample_url: string | null;
  anon_status: number | null;
  anon_length: number | null;
  checked_at: string | null;
  isExposed: boolean;
}

export const ExposureScreen: React.FC<{ onNavigate: (tab: string) => void }> = ({ onNavigate }) => {
  const [sources, setSources] = useState<ExposureSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{ sources: ExposureSource[] }>('/api/exposure');
      setSources(res.sources);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load exposure status');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    }, 20000);
    return () => clearInterval(timer);
  }, []);

  const runLiveProof = async () => {
    setChecking(true);
    setErr(null);
    try {
      await apiFetch('/api/exposure/check', { method: 'POST', body: JSON.stringify({}) });
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Exposure check failed');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-6">
      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
          {err}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
        <div>
          <h2 className="text-lg font-bold text-white">
            Two-Stage Public Exposure Verification &amp; Anonymous-Fetch Proof
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Stage 1 inspects cloud container ACL configuration. Stage 2 fires an unauthenticated HTTP GET with zero credentials and logs HTTP status + Content-Length (body capped and immediately discarded).
          </p>
        </div>
        <button
          type="button"
          onClick={runLiveProof}
          disabled={checking}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          {checking ? 'Probing Anonymous URLs...' : 'Run Exposure Proof Now'}
        </button>
      </div>

      {loading ? (
        <div className="text-sm text-slate-400">Checking storage exposure...</div>
      ) : sources.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-8 text-center text-sm text-slate-400">
          No sources available to check. Connect or upload data first.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {sources.map((s) => (
            <div
              key={s.source_id}
              className={`rounded-2xl border-2 p-6 transition ${
                s.isExposed
                  ? 'border-rose-500 bg-rose-950/35'
                  : 'border-emerald-500/40 bg-emerald-950/15'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  {s.isExposed ? (
                    <ShieldAlert className="h-9 w-9 text-rose-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-9 w-9 text-emerald-400 shrink-0" aria-hidden="true" />
                  )}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-bold text-white">{s.source_name}</span>
                      <span
                        className={`rounded-full px-3 py-0.5 text-xs font-bold uppercase ${
                          s.isExposed
                            ? 'bg-rose-600 text-white'
                            : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {s.isExposed ? 'PUBLICLY EXPOSED (PROOF RECORDED)' : 'PRIVATE & PROTECTED'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Checked: {formatIst(s.checked_at)} • Provider: <code>{s.source_kind}</code>
                    </div>
                  </div>
                </div>
                {s.isExposed && (
                  <button
                    type="button"
                    onClick={() => onNavigate('incidents')}
                    className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500"
                  >
                    View 72h Breach Incident →
                  </button>
                )}
              </div>

              <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-slate-200 mb-2">
                    <Lock className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                    <span>Check 1: Cloud Container ACL Configuration</span>
                  </div>
                  <div>
                    Public Access Level:{' '}
                    <span className="font-mono font-bold text-white">
                      {s.public_access_level ?? 'unverified'}
                    </span>
                  </div>
                  <div className="mt-1">
                    Public Read Flag:{' '}
                    <span className={s.config_public ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                      {s.config_public ? 'ENABLED (UNSAFE)' : 'DISABLED (PRIVATE)'}
                    </span>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-slate-200 mb-2">
                    <Globe className="h-4 w-4 text-sky-400" aria-hidden="true" />
                    <span>Check 2: Anonymous Unauthenticated HTTP GET Proof</span>
                  </div>
                  <div>
                    HTTP Status (Zero Credentials):{' '}
                    <span
                      className={`font-mono tabular-nums font-bold ${
                        s.anon_status === 200 ? 'text-rose-400' : 'text-emerald-400'
                      }`}
                    >
                      {s.anon_status ?? 'N/A'}{' '}
                      {s.anon_status === 200 ? '(ANYONE ON INTERNET CAN READ)' : '(ACCESS DENIED)'}
                    </span>
                  </div>
                  <div className="mt-1">
                    Content-Length Observed:{' '}
                    <span className="font-mono tabular-nums text-slate-200">
                      {s.anon_length !== null ? `${s.anon_length} bytes (body discarded)` : '—'}
                    </span>
                  </div>
                  {s.sample_url && (
                    <div className="mt-1 truncate font-mono text-[11px] text-slate-400" title={s.sample_url}>
                      Probe URL: {s.sample_url}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
