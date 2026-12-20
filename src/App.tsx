import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Database,
  FileCheck2,
  Flame,
  FolderSearch,
  LayoutDashboard,
  LogOut,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { apiFetch, setMemoryToken, type AuthUser, type PublicAppConfig } from './api';
import { LandingPage } from './components/LandingPage';
import { LegalModal, type LegalTab } from './components/LegalModal';
import { DataMapScreen, ExposureScreen } from './screens/DataMapAndExposure';
import { HomeScreen, SourcesScreen } from './screens/HomeAndSources';
import { IncidentScreen } from './screens/IncidentScreen';
import { EvidenceLedgerScreen, RequestsScreen } from './screens/LedgerAndRequests';

const NAV_ITEMS = [
  { id: 'home', label: '1. Home & Readiness', icon: LayoutDashboard },
  { id: 'sources', label: '2. Sources', icon: Database },
  { id: 'datamap', label: '3. Data Map', icon: FolderSearch },
  { id: 'exposure', label: '4. Exposure Proof', icon: ShieldAlert },
  { id: 'incidents', label: '5. 72h Incident & Drafts', icon: Clock },
  { id: 'ledger', label: '6. Evidence Ledger', icon: FileCheck2 },
  { id: 'requests', label: '7. Customer Requests', icon: UserCheck },
] as const;

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<string>('home');
  const [tabHistory, setTabHistory] = useState<string[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const navigateToTab = (nextTab: string) => {
    setActiveTab((current) => {
      if (current === nextTab) return current;
      setTabHistory((prev) => [...prev.slice(-14), current]);
      return nextTab;
    });
  };

  const goBackTab = () => {
    setTabHistory((prev) => {
      if (prev.length > 0) {
        const previous = prev[prev.length - 1];
        setActiveTab(previous);
        return prev.slice(0, -1);
      }
      setActiveTab('home');
      return prev;
    });
  };

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [businessName, setBusinessName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [demoBusy, setDemoBusy] = useState(false);
  const [demoBannerMsg, setDemoBannerMsg] = useState<string | null>(null);
  const [demoBannerIsErr, setDemoBannerIsErr] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    void (async () => {
      try {
        const pubCfg = await apiFetch<PublicAppConfig>('/api/public/config');
        setDemoMode(Boolean(pubCfg.demoMode));
      } catch {
        setDemoMode(false);
      }
      try {
        const me = await apiFetch<{ user: AuthUser; demoMode: boolean }>('/api/auth/me');
        setUser(me.user);
        setDemoMode(Boolean(me.demoMode));
      } catch {
        setUser(null);
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr(null);
    if (mode === 'register' && !acceptedTerms) {
      setAuthErr('Please confirm the Terms & Conditions and Privacy Policy checkbox to create an account.');
      return;
    }
    setAuthBusy(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        mode === 'login'
          ? { email: email.trim(), password }
          : {
              businessName: businessName.trim(),
              email: email.trim(),
              password,
              acceptedTerms: true,
              policyVersion: '2026-12-20',
            };
      const res = await apiFetch<{ token: string; user: AuthUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      // In-memory only (never localStorage) to support cross-origin preview iframes cleanly
      setMemoryToken(res.token);
      setUser(res.user);
      setActiveTab('home');
      setTabHistory([]);
      setPassword('');
    } catch (e) {
      setAuthErr(e instanceof Error ? e.message : 'Authentication failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const quickFillPersona = (demoEmail: string, demoPassword: string) => {
    setMode('login');
    setEmail(demoEmail);
    setPassword(demoPassword);
    setAuthErr(null);
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session state even if network failed
    }
    setMemoryToken(null);
    setUser(null);
    setAcceptedTerms(false);
    setDemoBannerMsg(null);
    setActiveTab('home');
    setTabHistory([]);
  };

  const runDemoAction = async (path: string, successMessage: string, nextTab?: string) => {
    setDemoBusy(true);
    setDemoBannerIsErr(false);
    setDemoBannerMsg(null);
    try {
      await apiFetch(path, { method: 'POST' });
      setDemoBannerMsg(successMessage);
      setRefreshTick((t) => t + 1);
      if (nextTab) navigateToTab(nextTab);
    } catch (e) {
      setDemoBannerIsErr(true);
      setDemoBannerMsg(e instanceof Error ? e.message : 'Demo action failed');
    } finally {
      setDemoBusy(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = (idx + 1) % NAV_ITEMS.length;
      navigateToTab(NAV_ITEMS[next].id);
      tabRefs.current[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = (idx - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
      navigateToTab(NAV_ITEMS[prev].id);
      tabRefs.current[prev]?.focus();
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#06070a] text-stone-300 flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-sm">
          <Clock className="h-5 w-5 text-amber-400 animate-spin" aria-hidden="true" />
          <span>Loading BreachClock workspace...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LandingPage
        demoMode={demoMode}
        mode={mode}
        setMode={setMode}
        businessName={businessName}
        setBusinessName={setBusinessName}
        email={email}
        setEmail={setEmail}
        password={password}
        setPassword={setPassword}
        acceptedTerms={acceptedTerms}
        setAcceptedTerms={setAcceptedTerms}
        authErr={authErr}
        setAuthErr={setAuthErr}
        authBusy={authBusy}
        onSubmit={handleAuthSubmit}
        onQuickFill={quickFillPersona}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#06070a] text-[#f4f1ea] flex flex-col">
      <header className="border-b border-white/[0.08] bg-[#0a0c12]/95 backdrop-blur-xl sticky top-0 z-20">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-xl bg-amber-500 p-2 shrink-0">
              <Clock className="h-5 w-5 text-[#06070a]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-lg tracking-tight text-[#f4f1ea]">BreachClock</span>
                {user.isDemoTenant && (
                  <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                    Synthetic Demo
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-stone-400">
                {user.tenantName} • <span className="text-stone-200">{user.email}</span> (
                <code className="text-amber-300">{user.role}</code>)
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border border-white/15 px-4 py-1.5 text-xs font-medium text-stone-200 hover:bg-white/[0.06] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" /> Sign Out
          </button>
        </div>

        <div className="mx-auto max-w-7xl px-4 overflow-x-auto">
          <div role="tablist" aria-label="BreachClock workspace sections" className="flex gap-1 pb-2">
            {NAV_ITEMS.map((item, idx) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  onClick={() => navigateToTab(item.id)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'bg-[#f4f1ea] text-[#06070a]'
                      : 'text-stone-400 hover:bg-white/[0.06] hover:text-[#f4f1ea]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Stage Demo Controls Bar (ONLY when DEMO_MODE=true AND demo tenant AND owner) */}
      {demoMode && user.isDemoTenant && user.role === 'owner' && (
        <div className="border-b border-amber-500/30 bg-amber-950/25">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-amber-200">
              <Wrench className="h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
              <strong>Stage Demo Controls (Synthetic Container Only):</strong>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  void runDemoAction(
                    '/api/demo/simulate-leak',
                    'Public container ACL flipped! Anonymous HTTP GET returned 200 OK & opened 72h breach incident.',
                    'exposure'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                <Flame className="h-3.5 w-3.5" aria-hidden="true" /> Simulate Leak
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  void runDemoAction(
                    '/api/demo/remediate-leak',
                    'Container ACL restored to private (anonymous HTTP GET now returns 403 Forbidden).',
                    'exposure'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Remediate Leak
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  void runDemoAction(
                    '/api/demo/tamper-ledger',
                    'Mutated 1 field directly in PostgreSQL ledger_entries! Click "Verify Chain & Signatures" to watch detection.',
                    'ledger'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-slate-900 px-3 py-1.5 font-semibold text-amber-300 hover:bg-slate-800 disabled:opacity-50"
              >
                Tamper 1 DB Row
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  void runDemoAction(
                    '/api/demo/reset',
                    'Demo environment cleanly reset with fresh synthetic salon files and verified BC1 genesis checkpoint.',
                    'home'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Demo Reset
              </button>
            </div>
          </div>
          {demoBannerMsg && (
            <div
              role="status"
              className={`mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 pb-2 text-xs font-medium ${
                demoBannerIsErr ? 'text-rose-300' : 'text-amber-300'
              }`}
            >
              <span>→ {demoBannerMsg}</span>
              <button
                type="button"
                aria-label="Dismiss demo notice"
                onClick={() => setDemoBannerMsg(null)}
                className="rounded p-0.5 hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      <main key={refreshTick} className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">
        {(activeTab !== 'home' || tabHistory.length > 0) && (
          <div className="mb-4 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={goBackTab}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3.5 py-1.5 text-xs font-semibold text-stone-200 transition hover:border-amber-400/60 hover:bg-white/[0.08] hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to{' '}
              {NAV_ITEMS.find((n) => n.id === (tabHistory[tabHistory.length - 1] ?? 'home'))?.label ??
                '1. Home & Readiness'}
            </button>
            <span className="text-[11px] text-stone-400">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? activeTab}
            </span>
          </div>
        )}
        {activeTab === 'home' && <HomeScreen user={user} onNavigate={navigateToTab} />}
        {activeTab === 'sources' && (
          <SourcesScreen
            user={user}
            demoMode={demoMode}
            onScanComplete={() => setRefreshTick((t) => t + 1)}
          />
        )}
        {activeTab === 'datamap' && <DataMapScreen />}
        {activeTab === 'exposure' && <ExposureScreen onNavigate={navigateToTab} />}
        {activeTab === 'incidents' && <IncidentScreen user={user} />}
        {activeTab === 'ledger' && <EvidenceLedgerScreen user={user} />}
        {activeTab === 'requests' && <RequestsScreen user={user} demoMode={demoMode} />}
      </main>

      <footer className="border-t border-slate-900 bg-slate-950 py-4 text-center text-[11px] text-slate-400 px-4">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 sm:flex-row">
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => setLegalTab('terms')} className="hover:text-amber-300 cursor-pointer">
              Terms
            </button>
            <button type="button" onClick={() => setLegalTab('privacy')} className="hover:text-amber-300 cursor-pointer">
              Privacy
            </button>
            <button type="button" onClick={() => setLegalTab('cookies')} className="hover:text-amber-300 cursor-pointer">
              Cookies
            </button>
          </div>
          <p className="text-center sm:text-right">
            BreachClock prepares structured drafts and tamper-evident BC1 records for human review — NOT legal advice, NOT compliance certification, and does NOT auto-submit to the Data Protection Board. All demo records are 100% synthetic.
          </p>
        </div>
      </footer>
      <LegalModal
        openTab={legalTab}
        onClose={() => setLegalTab(null)}
        onChangeTab={(tab) => setLegalTab(tab)}
      />
    </div>
  );
}
