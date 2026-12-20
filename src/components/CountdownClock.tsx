import React, { useEffect, useState } from 'react';
import { Clock, CheckCircle2, OctagonAlert } from 'lucide-react';
import { formatIst } from '../api';

interface CountdownClockProps {
  awareAtUtc: string;
  deadlineAtUtc: string;
  serverNowUtc: string;
  state: string;
}

/**
 * Back-of-the-room readable 72-hour countdown display.
 * Uses server-provided deadline_at and server clock offset; never computes aware_at + 72h in browser.
 */
export const CountdownClock: React.FC<CountdownClockProps> = ({
  awareAtUtc,
  deadlineAtUtc,
  serverNowUtc,
  state,
}) => {
  const [serverOffsetMs] = useState(() => new Date(serverNowUtc).getTime() - Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);
  const isStopped = state === 'CLOSED' || state === 'FALSE_POSITIVE';

  useEffect(() => {
    if (isStopped) return;
    const id = setInterval(() => {
      setNowMs(Date.now() + serverOffsetMs);
    }, 1000);
    return () => clearInterval(id);
  }, [isStopped, serverOffsetMs]);

  const deadlineMs = new Date(deadlineAtUtc).getTime();
  const remainingMs = deadlineMs - nowMs;
  const overdue = remainingMs < 0 && !isStopped;
  const absSec = Math.floor(Math.abs(remainingMs) / 1000);
  const hours = String(Math.floor(absSec / 3600)).padStart(2, '0');
  const mins = String(Math.floor((absSec % 3600) / 60)).padStart(2, '0');
  const secs = String(absSec % 60).padStart(2, '0');

  const urgencyClass =
    state === 'CLOSED'
      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
      : state === 'FALSE_POSITIVE'
        ? 'border-slate-700 bg-slate-900 text-slate-200'
        : overdue || remainingMs < 6 * 3600 * 1000
          ? 'border-rose-500/80 bg-rose-950/50 text-rose-100'
          : remainingMs < 24 * 3600 * 1000
            ? 'border-amber-500/70 bg-amber-950/40 text-amber-100'
            : 'border-indigo-500/50 bg-slate-900 text-white';

  return (
    <section
      aria-label="DPDP 72-Hour Detailed Report Countdown"
      className={`rounded-2xl border p-6 ${urgencyClass}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest opacity-90">
            {state === 'CLOSED' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            ) : (
              <OctagonAlert className="h-4 w-4 text-rose-400" aria-hidden="true" />
            )}
            <span>DPDP 72-Hour Detailed Report Clock (Server-Enforced)</span>
          </div>
          <div
            aria-live="off"
            className="mt-3 font-mono tabular-nums text-4xl font-bold tracking-tight sm:text-6xl"
          >
            {state === 'FALSE_POSITIVE' ? (
              'STOPPED (FALSE POSITIVE)'
            ) : state === 'CLOSED' ? (
              'FILED / CLOSED'
            ) : (
              <>
                {overdue ? '-' : ''}
                {hours}:{mins}:{secs}
              </>
            )}
          </div>
          <div className="mt-2 text-xs opacity-90">
            {overdue
              ? 'PAST 72-HOUR DEADLINE — Immediate submission & written Board extension required'
              : isStopped
                ? 'Clock stopped and anchored in tamper-evident BC1 evidence ledger'
                : 'Hours : Minutes : Seconds remaining until server-computed 72h deadline'}
          </div>
        </div>
        <div className="rounded-xl bg-slate-950/80 p-4 text-xs leading-relaxed text-slate-200 border border-slate-800">
          <div className="flex items-center gap-1.5 font-semibold text-white mb-1.5">
            <Clock className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            <span>Statutory Timestamps (IST)</span>
          </div>
          <div>
            <span className="text-slate-400">Confirmed Awareness:</span>{' '}
            <span className="font-mono tabular-nums text-slate-100">{formatIst(awareAtUtc)}</span>
          </div>
          <div className="mt-1">
            <span className="text-slate-400">Server 72h Deadline:</span>{' '}
            <span className="font-mono tabular-nums font-semibold text-amber-300">
              {formatIst(deadlineAtUtc)}
            </span>
          </div>
          <div className="mt-1">
            <span className="text-slate-400">Current State:</span>{' '}
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-indigo-300">
              {state}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
