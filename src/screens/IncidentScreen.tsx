import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Lock,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { apiFetch, formatIst, type AuthUser } from '../api';
import { CountdownClock } from '../components/CountdownClock';

interface IncidentRow {
  id: string;
  source_id: string | null;
  title: string;
  state: string;
  aware_at: string;
  deadline_at: string;
  false_positive_reason: string | null;
  extension_requested_at: string | null;
  extension_reason: string | null;
  reminders_sent_json: number[] | string;
  summary_json: {
    affectedDataTypes?: string[];
    estimatedRecordCount?: number;
    exposureHttpStatus?: number | null;
  };
  created_at: string;
}

interface DraftRow {
  id: string;
  kind: 'INITIAL_INTIMATION' | 'BOARD_REPORT' | 'CUSTOMER_NOTICE';
  language: 'en' | 'te' | 'hi';
  body: string;
  generation_mode: string;
  status: 'DRAFT' | 'APPROVED';
  approved_by: string | null;
  approved_at: string | null;
  redaction_proof_json: {
    scrubbedTokenCount?: number;
    scrubbedTypes?: string[];
    beforePreview?: string;
    afterPayloadJson?: string;
    fallbackReason?: string;
  };
  created_at: string;
}

export const IncidentScreen: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [serverNowUtc, setServerNowUtc] = useState<string>(new Date().toISOString());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [incidentHistory, setIncidentHistory] = useState<string[]>([]);
  const [activeIncident, setActiveIncident] = useState<IncidentRow | null>(null);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const selectIncident = (nextId: string) => {
    if (nextId === selectedId) return;
    if (selectedId) {
      setIncidentHistory((prev) => [...prev.slice(-9), selectedId]);
    }
    setSelectedId(nextId);
  };

  const goBackIncident = () => {
    setIncidentHistory((prev) => {
      if (prev.length === 0) return prev;
      setSelectedId(prev[prev.length - 1]);
      return prev.slice(0, -1);
    });
  };

  const [awareInput, setAwareInput] = useState('');
  const [fpReason, setFpReason] = useState('');
  const [extReason, setExtReason] = useState('');
  const [selectedLangs, setSelectedLangs] = useState<Array<'en' | 'te' | 'hi'>>(['en', 'te', 'hi']);
  const [rootCause, setRootCause] = useState('');
  const [operatorNote, setOperatorNote] = useState('');
  const [generating, setGenerating] = useState(false);

  const loadList = async () => {
    try {
      const res = await apiFetch<{ serverNowUtc: string; incidents: IncidentRow[] }>('/api/incidents');
      setServerNowUtc(res.serverNowUtc);
      setIncidents(res.incidents);
      if (res.incidents.length > 0 && !selectedId) {
        setSelectedId(res.incidents[0].id);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load incidents');
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id: string) => {
    try {
      const res = await apiFetch<{
        serverNowUtc: string;
        incident: IncidentRow;
        drafts: DraftRow[];
      }>(`/api/incidents/${id}`);
      setServerNowUtc(res.serverNowUtc);
      setActiveIncident(res.incident);
      setDrafts(res.drafts);
      setAwareInput(new Date(res.incident.aware_at).toISOString().slice(0, 16));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load incident details');
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    }
  }, [selectedId]);

  const confirmClock = async () => {
    if (!activeIncident) return;
    setErr(null);
    setNotice(null);
    try {
      const iso = awareInput ? new Date(awareInput).toISOString() : undefined;
      await apiFetch(`/api/incidents/${activeIncident.id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ confirmedAwareAtUtc: iso }),
      });
      setNotice('Awareness timestamp confirmed and server 72h deadline recomputed.');
      await loadDetail(activeIncident.id);
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to confirm clock');
    }
  };

  const markFalsePositive = async () => {
    if (!activeIncident) return;
    if (fpReason.trim().length < 5) {
      setErr('Please enter a written reason (at least 5 characters) before marking FALSE_POSITIVE.');
      return;
    }
    setErr(null);
    setNotice(null);
    try {
      await apiFetch(`/api/incidents/${activeIncident.id}/false-positive`, {
        method: 'POST',
        body: JSON.stringify({ reason: fpReason.trim() }),
      });
      setFpReason('');
      setNotice('Incident marked as FALSE_POSITIVE and recorded in ledger.');
      await loadDetail(activeIncident.id);
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to mark false positive');
    }
  };

  const requestExtension = async () => {
    if (!activeIncident) return;
    if (extReason.trim().length < 3) {
      setErr('Please enter a reason (at least 3 characters) to log an extension request.');
      return;
    }
    setErr(null);
    setNotice(null);
    try {
      await apiFetch(`/api/incidents/${activeIncident.id}/extension-request`, {
        method: 'POST',
        body: JSON.stringify({ reason: extReason.trim() }),
      });
      setExtReason('');
      setNotice('Board extension request logged. Deadline is NOT auto-extended.');
      await loadDetail(activeIncident.id);
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to request extension');
    }
  };

  const generateDrafts = async () => {
    if (!activeIncident || selectedLangs.length === 0) {
      setErr('Select at least one draft language (EN / TE / HI).');
      return;
    }
    setGenerating(true);
    setErr(null);
    setNotice(null);
    try {
      await apiFetch(`/api/incidents/${activeIncident.id}/drafts`, {
        method: 'POST',
        body: JSON.stringify({
          kinds: ['INITIAL_INTIMATION', 'BOARD_REPORT', 'CUSTOMER_NOTICE'],
          languages: selectedLangs,
          actionsTaken: ['Disabled anonymous public container access (verified HTTP 403)'],
          rootCause: rootCause.trim() || null,
          operatorNote: operatorNote.trim() || undefined,
        }),
      });
      setOperatorNote('');
      setNotice('Redacted drafts generated and verified against all 4 safety gates.');
      await loadDetail(activeIncident.id);
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to generate drafts');
    } finally {
      setGenerating(false);
    }
  };

  const approveDraft = async (draftId: string, closeIncident: boolean) => {
    if (!activeIncident) return;
    setErr(null);
    setNotice(null);
    try {
      await apiFetch(`/api/drafts/${draftId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ closeIncidentIfComplete: closeIncident }),
      });
      setNotice(
        closeIncident
          ? 'Draft approved by owner and incident marked CLOSED in BC1 ledger.'
          : 'Draft approved by owner and SHA-256 digest anchored in BC1 ledger.'
      );
      await loadDetail(activeIncident.id);
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Approval failed');
    }
  };

  const copyDraft = async (draft: DraftRow) => {
    try {
      await navigator.clipboard.writeText(draft.body);
      setCopiedId(draft.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setErr('Clipboard access was denied by the browser.');
    }
  };

  const downloadDraft = (draft: DraftRow) => {
    const blob = new Blob([draft.body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `breachclock-${draft.kind.toLowerCase()}-${draft.language}-${draft.id.slice(0, 6)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleLang = (lang: 'en' | 'te' | 'hi') => {
    setSelectedLangs((prev) =>
      prev.includes(lang) ? prev.filter((l) => l !== lang) : [...prev, lang]
    );
  };

  if (loading) {
    return <div className="text-sm text-slate-400">Loading 72-hour incidents...</div>;
  }

  if (incidents.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/60 p-10 text-center">
        <ShieldAlert className="mx-auto h-9 w-9 text-slate-500 mb-2" aria-hidden="true" />
        <h2 className="text-base font-bold text-white">No Active Breach Incidents</h2>
        <p className="mt-1 text-xs text-slate-400 max-w-md mx-auto">
          All connected storage containers are currently private. If you are in Demo Mode, click <strong>Simulate Leak</strong> in the top stage bar to open a real 72-hour incident clock.
        </p>
      </div>
    );
  }

  const remindersSent: number[] = activeIncident
    ? Array.isArray(activeIncident.reminders_sent_json)
      ? activeIncident.reminders_sent_json
      : []
    : [];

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

      {/* Incident Selector */}
      <div className="flex flex-wrap items-center gap-2">
        {incidentHistory.length > 0 && (
          <button
            type="button"
            onClick={goBackIncident}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-stone-200 hover:border-indigo-400/60 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back
          </button>
        )}
        {incidents.map((inc) => (
          <button
            type="button"
            key={inc.id}
            onClick={() => selectIncident(inc.id)}
            className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
              selectedId === inc.id
                ? 'border-indigo-500 bg-indigo-950/40 text-white'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600'
            }`}
          >
            <div className="font-bold">{inc.title}</div>
            <div className="mt-0.5 text-[11px] text-slate-400 font-mono">
              {inc.state} • {formatIst(inc.aware_at)}
            </div>
          </button>
        ))}
      </div>

      {activeIncident && (
        <>
          <CountdownClock
            awareAtUtc={activeIncident.aware_at}
            deadlineAtUtc={activeIncident.deadline_at}
            serverNowUtc={serverNowUtc}
            state={activeIncident.state}
          />

          {/* Recorded Metadata (Reminders, FP reason, Extension request) */}
          {(remindersSent.length > 0 ||
            activeIncident.false_positive_reason ||
            activeIncident.extension_requested_at) && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
              {remindersSent.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-amber-200">
                  <strong>Reminder Milestones Triggered:</strong>{' '}
                  <span className="font-mono">{remindersSent.map((h) => `${h}h`).join(', ')}</span>
                </div>
              )}
              {activeIncident.extension_requested_at && (
                <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3 text-sky-200">
                  <strong>Board Extension Logged:</strong> {formatIst(activeIncident.extension_requested_at)}
                  <div className="mt-0.5 text-sky-300">{activeIncident.extension_reason}</div>
                </div>
              )}
              {activeIncident.false_positive_reason && (
                <div className="rounded-xl border border-slate-700 bg-slate-900 p-3 text-slate-200">
                  <strong>False Positive Reason:</strong> {activeIncident.false_positive_reason}
                </div>
              )}
            </div>
          )}

          {/* Clock Controls (Owner only) */}
          {user.role === 'owner' && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 text-xs">
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <label htmlFor="aware-time" className="block font-bold text-white">
                  Confirm Awareness Timestamp (UTC)
                </label>
                <input
                  id="aware-time"
                  type="datetime-local"
                  value={awareInput}
                  onChange={(e) => setAwareInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
                <button
                  type="button"
                  onClick={confirmClock}
                  className="w-full rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-500"
                >
                  Confirm Clock &amp; Recompute 72h
                </button>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <label htmlFor="ext-reason" className="block font-bold text-white">
                  Log Board Extension Request
                </label>
                <input
                  id="ext-reason"
                  value={extReason}
                  onChange={(e) => setExtReason(e.target.value)}
                  placeholder="Forensic investigation pending..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
                <button
                  type="button"
                  onClick={requestExtension}
                  className="w-full rounded-lg border border-sky-500/50 bg-sky-950/40 px-3 py-2 font-semibold text-sky-200 hover:bg-sky-900/50"
                >
                  Record Request (No Auto-Extend)
                </button>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <label htmlFor="fp-reason" className="block font-bold text-white">
                  Mark False Positive (Written Reason)
                </label>
                <input
                  id="fp-reason"
                  value={fpReason}
                  onChange={(e) => setFpReason(e.target.value)}
                  placeholder="Synthetic test fixture confirmed..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
                <button
                  type="button"
                  onClick={markFalsePositive}
                  className="w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 font-semibold text-slate-200 hover:bg-slate-700"
                >
                  Stop Clock as False Positive
                </button>
              </div>
            </div>
          )}

          {/* Draft Generator */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-white">
                  <Sparkles className="h-5 w-5 text-indigo-400" aria-hidden="true" />
                  Redacted Incident Draft Generator (EN / TE / HI)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Free-form operator notes are scanned, blocked, and dropped before drafting. Raw PII is scrubbed and verified with 4 mandatory safety gates.
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                {(['en', 'te', 'hi'] as const).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => toggleLang(lang)}
                    className={`rounded-lg border px-3 py-1.5 font-bold uppercase ${
                      selectedLangs.includes(lang)
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-700 bg-slate-950 text-slate-400'
                    }`}
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
              <div>
                <label htmlFor="root-cause" className="mb-1 block font-semibold text-slate-300">
                  Root Cause (leave blank to preserve [TO CONFIRM])
                </label>
                <input
                  id="root-cause"
                  value={rootCause}
                  onChange={(e) => setRootCause(e.target.value)}
                  placeholder="Misconfigured public blob ACL during migration"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="op-note" className="mb-1 block font-semibold text-slate-300">
                  Untrusted Operator Note (PII Redaction Proof Test)
                </label>
                <input
                  id="op-note"
                  value={operatorNote}
                  onChange={(e) => setOperatorNote(e.target.value)}
                  placeholder="Try pasting a fake PAN like ABCPK9988Z — watch it get blocked"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={generateDrafts}
              disabled={generating}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
              {generating ? 'Generating & Validating Drafts...' : 'Generate EN/TE/HI Draft Bundle'}
            </button>
          </div>

          {/* Generated Drafts */}
          {drafts.length > 0 && (
            <div className="space-y-4">
              {drafts.map((d) => (
                <article key={d.id} className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-white">{d.kind}</span>
                      <span className="rounded bg-indigo-950 border border-indigo-500/40 px-2 py-0.5 font-mono text-[11px] font-bold uppercase text-indigo-300">
                        {d.language}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                        {d.generation_mode}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          d.status === 'APPROVED'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {d.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => void copyDraft(d)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        {copiedId === d.id ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadDraft(d)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download
                      </button>
                      {d.status === 'DRAFT' && user.role === 'owner' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void approveDraft(d.id, false)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-600"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> Approve Draft
                          </button>
                          <button
                            type="button"
                            onClick={() => void approveDraft(d.id, true)}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
                          >
                            Approve &amp; Close Incident
                          </button>
                        </>
                      )}
                      {d.status === 'DRAFT' && user.role !== 'owner' && (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Owner approval required
                        </span>
                      )}
                    </div>
                  </div>

                  {d.redaction_proof_json && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-[11px] text-slate-300">
                      <strong>Redaction Proof:</strong>{' '}
                      <span className="font-mono tabular-nums text-emerald-300">
                        {d.redaction_proof_json.scrubbedTokenCount ?? 0} PII token(s) scrubbed
                      </span>
                      {d.redaction_proof_json.scrubbedTypes && d.redaction_proof_json.scrubbedTypes.length > 0
                        ? ` (${d.redaction_proof_json.scrubbedTypes.join(', ')})`
                        : ''}
                      {' — '}
                      {d.redaction_proof_json.beforePreview}
                      {d.redaction_proof_json.fallbackReason && (
                        <div className="mt-1 text-amber-300">
                          Fallback note: {d.redaction_proof_json.fallbackReason}
                        </div>
                      )}
                    </div>
                  )}

                  <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950 p-4 font-sans text-xs leading-relaxed text-slate-100">
                    {d.body}
                  </pre>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
