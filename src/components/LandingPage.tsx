import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Clock,
  ExternalLink,
  FileCheck2,
  Languages,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { BreachClockScene3D } from './BreachClockScene3D';
import { CookieNotice, LegalModal, type LegalTab } from './LegalModal';

interface LandingPageProps {
  demoMode: boolean;
  mode: 'login' | 'register';
  setMode: (m: 'login' | 'register') => void;
  businessName: string;
  setBusinessName: (v: string) => void;
  email: string;
  setEmail: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  acceptedTerms: boolean;
  setAcceptedTerms: (v: boolean) => void;
  authErr: string | null;
  setAuthErr: (v: string | null) => void;
  authBusy: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onQuickFill: (demoEmail: string, demoPassword: string) => void;
}

const CHAPTERS = [
  { id: 'chapter-00', code: '00', label: 'The Clock' },
  { id: 'chapter-01', code: '01', label: 'Breach Portal' },
  { id: 'chapter-02', code: '02', label: 'The Dive' },
  { id: 'chapter-03', code: '03', label: 'Inside Core' },
  { id: 'chapter-04', code: '04', label: 'Sealed Proof' },
  { id: 'chapter-05', code: '05', label: 'Sanctum Login' },
] as const;

const SAMPLE_DRAFTS: Record<'en' | 'te' | 'hi', { label: string; banner: string; lines: string[] }> = {
  en: {
    label: 'English',
    banner: 'DRAFT FOR HUMAN REVIEW — NOT LEGAL ADVICE',
    lines: [
      '1. What Happened — Storage container allowed unauthenticated read access (verified HTTP 200).',
      '2. Categories — Email addresses, Indian mobile numbers (masked counts only; zero raw PII).',
      '3. Timing — Awareness recorded in IST; statutory 72-hour detailed report clock active.',
      '4. Cause — [TO CONFIRM] pending operator verification prior to filing.',
    ],
  },
  te: {
    label: 'తెలుగు',
    banner: 'MACHINE-DRAFTED TELUGU — న్యాయ సమీక్ష తప్పనిసరి | NOT LEGAL ADVICE',
    lines: [
      '1. ఏమి జరిగింది — క్లౌడ్ స్టోరేజ్ కంటైనర్‌లో అనధికార పబ్లిక్ యాక్సెస్ గుర్తించబడింది (HTTP 200).',
      '2. ప్రభావితమైన డేటా — ఈమెయిల్ చిరునామాలు, మొబైల్ నంబర్లు (మాస్క్ చేసిన గణన మాత్రమే).',
      '3. 72-గంటల గడువు — గుర్తించిన సమయం IST లో నమోదు చేయబడింది.',
      '4. కారణం — [TO CONFIRM] (ఫైలింగ్ ముందు నిర్ధారించండి).',
    ],
  },
  hi: {
    label: 'हिन्दी',
    banner: 'MACHINE-DRAFTED HINDI — विधिक समीक्षा आवश्यक | NOT LEGAL ADVICE',
    lines: [
      '1. क्या हुआ — क्लाउड स्टोरेज कंटेनर पर अनधिकृत सार्वजनिक पहुँच पाई गई (HTTP 200)।',
      '2. प्रभावित श्रेणियाँ — ईमेल पते, भारतीय मोबाइल नंबर (केवल मास्क की गई गणना)।',
      '3. समय-सीमा — संज्ञान समय IST में दर्ज; 72-घंटे की विस्तृत रिपोर्ट घड़ी सक्रिय।',
      '4. कारण — [TO CONFIRM] (प्रस्तुति से पहले पुष्टि आवश्यक)।',
    ],
  },
};

const CHAIN_PREVIEW_BLOCKS = [
  { seq: '01', event: 'TENANT_BOOTSTRAPPED', hash: 'a91f3e…4c21' },
  { seq: '02', event: 'SCAN_COMPLETED', hash: 'f74c08…9e10' },
  { seq: '03', event: 'EXPOSURE_VERIFIED', hash: '3d8b12…6a47' },
  { seq: '04', event: 'ED25519_CHECKPOINT', hash: 'e52a90…1b88' },
];

export function LandingPage({
  demoMode,
  mode,
  setMode,
  businessName,
  setBusinessName,
  email,
  setEmail,
  password,
  setPassword,
  acceptedTerms,
  setAcceptedTerms,
  authErr,
  setAuthErr,
  authBusy,
  onSubmit,
  onQuickFill,
}: LandingPageProps) {
  const scrollProgressRef = useRef(0);
  const pointerRef = useRef({ x: 0, y: 0 });
  const stageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [activeChapter, setActiveChapter] = useState(0);
  const [chapterHistory, setChapterHistory] = useState<number[]>([]);
  const [scrollPct, setScrollPct] = useState(0);
  const [previewLang, setPreviewLang] = useState<'en' | 'te' | 'hi'>('en');
  const [prevLang, setPrevLang] = useState<'en' | 'te' | 'hi' | null>(null);
  const [tamperSim, setTamperSim] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalTab | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onMq = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onMq);

    let lastIdx = -1;
    let lastPct = -1;
    let rafPending = false;

    const updateStages = () => {
      rafPending = false;
      const vh = Math.max(1, window.innerHeight);
      const center = vh * 0.5;
      const isReduced = mq.matches;

      stageRefs.current.forEach((el, idx) => {
        if (!el) return;
        if (isReduced) {
          el.style.setProperty('--bc-opacity', '1');
          el.style.setProperty('--bc-shift', '0px');
          el.style.setProperty('transform', 'none');
          return;
        }
        const section = el.closest('section');
        if (!section) return;
        const rect = section.getBoundingClientRect();
        const secCenter = rect.top + rect.height * 0.5;
        const dist = (secCenter - center) / (vh * 0.8);
        const absDist = Math.abs(dist);

        const plateau = idx === 0 || idx === CHAPTERS.length - 1 ? 0.42 : 0.25;
        let opacity = 1;
        if (absDist > plateau) {
          const t = Math.min(1, (absDist - plateau) / 0.56);
          opacity = 1 - t * t * (3 - 2 * t);
        }
        opacity = Math.max(0.03, Math.min(1, opacity));

        // Subtle zoom-out-from-depth effect as words arrive from the dimension
        const shiftPx = Math.max(-52, Math.min(52, dist * 46));
        const scale = 1 - Math.min(0.06, Math.max(0, absDist - 0.1) * 0.075);
        el.style.setProperty('--bc-opacity', opacity.toFixed(3));
        el.style.transform = `translate3d(0, ${shiftPx.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      });
    };

    const onScroll = () => {
      const docHeight = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const p = Math.max(0, Math.min(1, window.scrollY / docHeight));
      scrollProgressRef.current = p;

      const idx = Math.min(CHAPTERS.length - 1, Math.floor(p * CHAPTERS.length));
      if (idx !== lastIdx) {
        lastIdx = idx;
        setActiveChapter(idx);
      }
      const roundedPct = Math.round(p * 100);
      if (Math.abs(roundedPct - lastPct) >= 2) {
        lastPct = roundedPct;
        setScrollPct(roundedPct);
      }
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(updateStages);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      pointerRef.current.y = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
    };

    onScroll();
    updateStages();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', updateStages, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      mq.removeEventListener('change', onMq);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', updateStages);
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, []);

  const scrollToChapter = (id: string, recordHistory = true) => {
    const targetIdx = CHAPTERS.findIndex((c) => c.id === id);
    if (recordHistory && targetIdx !== -1 && targetIdx !== activeChapter) {
      setChapterHistory((prev) => [...prev.slice(-9), activeChapter]);
    }
    document.getElementById(id)?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  };

  const goBackChapter = () => {
    if (chapterHistory.length > 0) {
      const prevIdx = chapterHistory[chapterHistory.length - 1];
      setChapterHistory((prev) => prev.slice(0, -1));
      scrollToChapter(CHAPTERS[prevIdx]?.id ?? 'chapter-00', false);
    } else if (activeChapter > 0) {
      scrollToChapter(CHAPTERS[activeChapter - 1]?.id ?? 'chapter-00', false);
    } else {
      scrollToChapter('chapter-00', false);
    }
  };

  const backChapterTarget =
    chapterHistory.length > 0
      ? CHAPTERS[chapterHistory[chapterHistory.length - 1]]
      : activeChapter > 0
        ? CHAPTERS[activeChapter - 1]
        : null;

  const currentDraft = SAMPLE_DRAFTS[previewLang];

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#03050c] text-[#f5ede2] selection:bg-teal-400/30 selection:text-teal-100">
      {/* Pinned Full-Viewport Dive-Into-The-Clock 3D Dimension */}
      <BreachClockScene3D
        scrollProgressRef={scrollProgressRef}
        pointerRef={pointerRef}
        reducedMotion={reducedMotion}
      />

      {/* Light edge-only frame vignette so the stars, nebulae, and tourbillon clock shine vividly */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[1]"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, transparent 56%, rgba(3, 5, 12, 0.34) 100%), linear-gradient(180deg, rgba(3, 5, 12, 0.3) 0%, transparent 14%, transparent 86%, rgba(3, 5, 12, 0.42) 100%)',
        }}
      />

      {/* Top Hairline Scroll Progress Bar (champagne -> aurora-teal) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2px] bg-white/[0.04]"
      >
        <div
          className="h-full bg-gradient-to-r from-[#e8c59e] via-[#f6dfc2] to-[#5eead4] transition-[width] duration-100 ease-out"
          style={{ width: `${scrollPct}%` }}
        />
      </div>

      {/* Bottom-Left Live Dimension Depth HUD */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed bottom-5 left-6 z-30 hidden items-center gap-3 font-mono text-[10px] uppercase tracking-[0.22em] text-stone-300/90 lg:flex"
      >
        <span className="h-[1px] w-6 bg-[#5eead4]" />
        <span className="text-[#e8c59e] tabular-nums">{String(scrollPct).padStart(3, '0')}%</span>
        <span className="text-white/30">·</span>
        <span>{CHAPTERS[activeChapter]?.label ?? 'The Clock'}</span>
      </div>

      {/* Minimal Architectural Header */}
      <header className="fixed inset-x-0 top-0 z-30 border-b border-white/[0.08] bg-[#03050c]/68">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4 lg:px-10">
          <button
            type="button"
            onClick={() => scrollToChapter('chapter-00')}
            className="flex items-center gap-3 text-left cursor-pointer"
          >
            <span className="font-mono text-[11px] font-semibold tracking-[0.28em] text-amber-400">BC</span>
            <span className="font-display text-lg font-bold tracking-tight text-[#f4f1ea]">BreachClock</span>
          </button>

          <nav
            aria-label="Scroll chapters"
            className="hidden items-center gap-7 font-mono text-[11px] uppercase tracking-[0.16em] text-stone-300 md:flex"
          >
            <button
              type="button"
              onClick={() => scrollToChapter('chapter-01')}
              className="transition hover:text-amber-300 cursor-pointer"
            >
              Portal
            </button>
            <button
              type="button"
              onClick={() => scrollToChapter('chapter-03')}
              className="transition hover:text-sky-300 cursor-pointer"
            >
              72h Core
            </button>
            <button
              type="button"
              onClick={() => scrollToChapter('chapter-04')}
              className="transition hover:text-amber-300 cursor-pointer"
            >
              Ledger
            </button>
            <a
              href="/verifier.html"
              className="inline-flex items-center gap-1 transition hover:text-amber-300"
            >
              Verifier <ExternalLink className="h-3 w-3 opacity-80" aria-hidden="true" />
            </a>
          </nav>

          <button
            type="button"
            onClick={() => scrollToChapter('chapter-05')}
            className="bc-shimmer-btn inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-[#e8c59e] to-[#99f6e4] px-5 py-2 text-xs font-bold text-[#03050c] transition hover:brightness-110 cursor-pointer"
          >
            Enter Sanctum
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Floating Back Button after jumping or scrolling to any chapter */}
      {(activeChapter > 0 || chapterHistory.length > 0) && (
        <button
          type="button"
          onClick={goBackChapter}
          aria-label={`Back to ${backChapterTarget?.label ?? 'The Clock'}`}
          className="fixed left-6 top-[78px] z-30 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#050814]/88 px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-stone-100 shadow-lg transition hover:border-[#e8c59e]/70 hover:text-[#e8c59e] cursor-pointer lg:left-10"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to {backChapterTarget?.label ?? 'The Clock'}
        </button>
      )}

      {/* Right-Edge Minimal HUD Scroll Rail */}
      <aside
        aria-label="Dimension depth progress"
        className="fixed right-5 top-1/2 z-30 hidden -translate-y-1/2 flex-col items-end gap-3 xl:flex"
      >
        <div className="mb-1 font-mono text-[10px] tracking-[0.2em] text-sky-300/90 tabular-nums">
          {String(scrollPct).padStart(3, '0')}%
        </div>
        {CHAPTERS.map((ch, idx) => {
          const isCurrent = activeChapter === idx;
          return (
            <button
              key={ch.id}
              type="button"
              onClick={() => scrollToChapter(ch.id)}
              className="group flex items-center gap-2.5 cursor-pointer"
              aria-current={isCurrent ? 'step' : undefined}
              aria-label={`Jump to chapter ${ch.code}: ${ch.label}`}
            >
              <span
                className={`font-mono text-[10px] uppercase tracking-[0.18em] transition ${
                  isCurrent ? 'text-amber-300 opacity-100' : 'text-stone-400 opacity-0 group-hover:opacity-100'
                }`}
              >
                {ch.label}
              </span>
              <span
                className={`h-[2px] transition-all duration-300 ${
                  isCurrent ? 'w-8 bg-amber-400' : 'w-3 bg-white/30 group-hover:w-5 group-hover:bg-sky-300'
                }`}
              />
            </button>
          );
        })}
      </aside>

      {/* Scrollable Dimensional Story Layer */}
      <main className="relative z-10">
        {/* CHAPTER 00 — Establishing Outside Clock */}
        <section
          id="chapter-00"
          className="relative flex min-h-[108vh] flex-col justify-between px-6 pt-28 pb-12 lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[0] = el;
            }}
            className="bc-scroll-stage mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center"
          >
            <div className="max-w-3xl space-y-6">
              <div className="font-mono text-xs uppercase tracking-[0.34em] text-amber-400 animate-bc-fade-up">
                00 · Outer Chronometer · DPDP India
              </div>
              <h1
                className="font-display font-extrabold tracking-[-0.04em] leading-[0.92] text-[#f4f1ea] drop-shadow-[0_10px_38px_rgba(0,0,0,0.75)] animate-bc-fade-up"
                style={{ fontSize: 'clamp(3.2rem, 8vw, 6.9rem)' }}
              >
                Step inside the clock.
              </h1>
              <p className="max-w-xl text-base font-medium leading-relaxed text-stone-200 drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)] sm:text-lg animate-bc-fade-up-delay-1">
                Scroll forward to breach the chronometer portal. Travel into the alternate vault dimension where exposed data is mapped without storing raw identifiers, verified, and sealed forever.
              </p>
              <div className="flex flex-wrap items-center gap-5 pt-2 animate-bc-fade-up-delay-2">
                <button
                  type="button"
                  onClick={() => scrollToChapter('chapter-02')}
                  className="bc-shimmer-btn inline-flex items-center gap-2.5 rounded-full bg-gradient-to-r from-[#e8c59e] to-[#5eead4] px-7 py-3.5 text-sm font-bold text-[#03050c] transition hover:brightness-110 cursor-pointer"
                >
                  Enter the Dimension
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollToChapter('chapter-05')}
                  className="inline-flex items-center gap-1.5 border-b border-white/45 pb-1 font-mono text-xs uppercase tracking-[0.14em] text-stone-100 transition hover:border-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  Skip to Sign In
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          <div className="mx-auto flex w-full max-w-7xl flex-wrap items-end justify-between gap-6 border-t border-white/[0.12] pt-6">
            <div className="grid grid-cols-3 gap-6 sm:gap-12 font-mono text-xs">
              <div>
                <div className="text-lg font-bold text-[#f4f1ea] tabular-nums">72H</div>
                <div className="text-[10px] uppercase tracking-[0.18em] text-stone-300">Server Clock</div>
              </div>
              <div>
                <div className="text-lg font-bold text-[#f4f1ea] tabular-nums">1.0000</div>
                <div className="text-[10px] uppercase tracking-[0.18em] text-stone-300">560-Sample F1</div>
              </div>
              <div>
                <div className="text-lg font-bold text-[#f4f1ea]">EN·TE·HI</div>
                <div className="text-[10px] uppercase tracking-[0.18em] text-stone-300">Draft Languages</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => scrollToChapter('chapter-01')}
              className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.28em] text-amber-300 transition hover:text-white cursor-pointer"
            >
              Scroll to unlock portal
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </section>

        {/* CHAPTER 01 — Shields Open, Approaching Aperture */}
        <section
          id="chapter-01"
          className="flex min-h-[110vh] items-center justify-center px-6 py-28 text-center lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[1] = el;
            }}
            className="bc-scroll-stage mx-auto max-w-4xl space-y-6"
          >
            <div className="font-mono text-xs uppercase tracking-[0.38em] text-sky-300">
              01 · Unlocking Outer Seals
            </div>
            <h2
              className="font-display font-extrabold tracking-[-0.04em] leading-[0.95] text-[#f4f1ea] drop-shadow-[0_10px_42px_rgba(0,0,0,0.85)]"
              style={{ fontSize: 'clamp(2.8rem, 6.4vw, 5.6rem)' }}
            >
              Open the vault. Leave raw data behind.
            </h2>
            <p className="mx-auto max-w-2xl text-sm font-medium leading-relaxed text-stone-200 sm:text-base">
              Eight Indian PII detectors inspect CSV, XLSX, DOCX, and PDF uploads in memory — blocking disguised executables, XXE, and HTML injections while storing only masked counts and salted HMAC hashes.
            </p>
            <div className="mx-auto inline-flex flex-wrap items-center justify-center gap-x-8 gap-y-2 border-t border-white/15 pt-5 font-mono text-xs uppercase tracking-[0.2em] text-amber-300">
              <span>Aadhaar Verhoeff</span>
              <span>PAN · IFSC</span>
              <span>UPI · Mobile</span>
              <span>Bank · DOB</span>
            </div>
          </div>
        </section>

        {/* CHAPTER 02 — Diving STRAIGHT THROUGH the Wormhole Tunnel */}
        <section
          id="chapter-02"
          className="flex min-h-[112vh] items-center justify-center px-6 py-28 text-center lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[2] = el;
            }}
            className="bc-scroll-stage mx-auto max-w-4xl space-y-6"
          >
            <div className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-[0.38em] text-amber-400">
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              02 · Entering Breach Dimension
            </div>
            <h2
              className="font-display font-extrabold tracking-[-0.04em] leading-[0.94] text-[#f4f1ea] drop-shadow-[0_10px_44px_rgba(0,0,0,0.9)]"
              style={{ fontSize: 'clamp(2.9rem, 6.8vw, 5.9rem)' }}
            >
              Prove every exposure. Zero SSRF leaks.
            </h2>
            <p className="mx-auto max-w-2xl text-sm font-medium leading-relaxed text-sky-100 sm:text-base">
              Two-stage unauthenticated HTTP verification checks real public reachability — resolving DNS first, rejecting loopback/private/metadata IPs, disabling redirects, and capping streams at 1 MB.
            </p>
          </div>
        </section>

        {/* CHAPTER 03 — Inside the Alternate Dimension: BreachCore Planetary Vault */}
        <section
          id="chapter-03"
          className="flex min-h-[110vh] items-center px-6 py-28 lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[3] = el;
            }}
            className="bc-scroll-stage mx-auto grid w-full max-w-7xl grid-cols-1 lg:grid-cols-12"
          >
            <div className="hidden lg:col-span-4 lg:block" />
            <div className="lg:col-span-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-[0.32em] text-sky-300">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  03 · Inside the Core · 72h Multilingual Drafts
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {prevLang && prevLang !== previewLang && (
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewLang(prevLang);
                        setPrevLang(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-[#050918]/90 px-3 py-1.5 text-[11px] font-medium text-stone-200 transition hover:border-sky-300/60 hover:text-white cursor-pointer"
                    >
                      <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                      Back
                    </button>
                  )}
                  <div className="inline-flex rounded-full border border-sky-400/25 bg-[#050918]/90 p-1">
                    {(['en', 'te', 'hi'] as const).map((lang) => (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => {
                          if (lang !== previewLang) {
                            setPrevLang(previewLang);
                            setPreviewLang(lang);
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          previewLang === lang
                            ? 'bg-sky-300 text-[#040716]'
                            : 'text-stone-300 hover:text-[#f4f1ea]'
                        }`}
                      >
                        <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                        {SAMPLE_DRAFTS[lang].label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <h2
                className="font-display font-extrabold tracking-[-0.036em] leading-[0.96] text-[#f4f1ea] drop-shadow-[0_8px_32px_rgba(0,0,0,0.85)]"
                style={{ fontSize: 'clamp(2.4rem, 5vw, 4.35rem)' }}
              >
                English, Telugu, and Hindi in seconds.
              </h2>

              <div className="mt-7 rounded-2xl border border-sky-300/20 border-t-sky-300/40 bg-[#050a18]/86 p-6 shadow-2xl sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.1] pb-3">
                  <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-300">
                    {currentDraft.banner}
                  </h3>
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-sky-300/80">
                    Deterministic Template
                  </span>
                </div>
                <div className="mt-5 space-y-3.5 text-sm leading-relaxed text-stone-100">
                  {currentDraft.lines.map((line, i) => (
                    <p key={i} className="border-l-2 border-sky-400/65 pl-4">
                      {line}
                    </p>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* CHAPTER 04 — Sealed Cryptographic Evidence Ledger */}
        <section
          id="chapter-04"
          className="flex min-h-[108vh] items-center px-6 py-28 lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[4] = el;
            }}
            className="bc-scroll-stage mx-auto grid w-full max-w-7xl grid-cols-1 lg:grid-cols-12"
          >
            <div className="lg:col-span-7">
              <div className="mb-4 flex items-center gap-2 font-mono text-xs uppercase tracking-[0.32em] text-amber-400">
                <FileCheck2 className="h-4 w-4" aria-hidden="true" />
                04 · Cryptographic Ledger
              </div>
              <h2
                className="font-display font-extrabold tracking-[-0.036em] leading-[0.96] text-[#f4f1ea] drop-shadow-[0_8px_32px_rgba(0,0,0,0.85)]"
                style={{ fontSize: 'clamp(2.4rem, 5vw, 4.35rem)' }}
              >
                Locked per tenant. Signed with Ed25519.
              </h2>

              <div className="mt-7 rounded-2xl border border-amber-300/20 border-t-amber-300/40 bg-[#050a18]/86 p-7 shadow-2xl sm:p-9">
                <h3 className="font-display text-lg font-bold text-[#f4f1ea]">
                  Offline-Verifiable BC1 Hash Chain
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-stone-200">
                  Every scan, exposure check, draft approval, and erasure receipt is hash-chained inside database transactions and signed in checkpoints. Verify anywhere with no server online.
                </p>

                <div className="mt-5 space-y-2">
                  {CHAIN_PREVIEW_BLOCKS.map((blk, i) => {
                    const broken = tamperSim && i >= 1;
                    return (
                      <div
                        key={blk.seq}
                        className={`flex items-center justify-between rounded-lg border px-4 py-2.5 font-mono text-xs transition ${
                          broken
                            ? 'border-rose-500/60 bg-rose-950/65 text-rose-200'
                            : 'border-white/[0.1] bg-[#040712]/90 text-stone-200'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <span className={broken ? 'text-rose-400 font-bold' : 'text-amber-400 font-bold'}>
                            #{blk.seq}
                          </span>
                          <span>{blk.event}</span>
                        </div>
                        <span className={broken ? 'text-rose-300' : 'text-sky-300/75'}>
                          {broken ? 'HASH MISMATCH' : blk.hash}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setTamperSim((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition cursor-pointer ${
                      tamperSim
                        ? 'border-emerald-400/55 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60'
                        : 'border-rose-400/45 bg-rose-950/50 text-rose-200 hover:bg-rose-900/50'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {tamperSim ? '← Back to Valid Preview' : 'Simulate 1-Byte Tamper'}
                  </button>
                  <a
                    href="/verifier.html"
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/[0.06] px-4 py-2 text-xs font-semibold text-[#f4f1ea] transition hover:border-amber-400/70 hover:text-amber-300"
                  >
                    Open Offline Verifier
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>
            <div className="hidden lg:col-span-5 lg:block" />
          </div>
        </section>

        {/* CHAPTER 05 — CRAZY SANCTUM SIGN-IN PORTAL */}
        <section
          id="chapter-05"
          className="flex min-h-[108vh] flex-col justify-between px-6 pt-28 pb-10 lg:px-10"
        >
          <div
            ref={(el) => {
              stageRefs.current[5] = el;
            }}
            className="bc-scroll-stage mx-auto my-auto grid w-full max-w-7xl grid-cols-1 gap-12 lg:grid-cols-12 lg:items-center"
          >
            <div className="space-y-6 lg:col-span-6">
              <div className="font-mono text-xs uppercase tracking-[0.34em] text-amber-400">
                05 · Inner Sanctum · Access Portal
              </div>
              <h2
                className="font-display font-extrabold tracking-[-0.04em] leading-[0.94] text-[#f4f1ea] drop-shadow-[0_10px_38px_rgba(0,0,0,0.85)]"
                style={{ fontSize: 'clamp(2.8rem, 5.8vw, 5rem)' }}
              >
                You&apos;ve reached the core. Sign in.
              </h2>
              <p className="max-w-md text-sm font-medium leading-relaxed text-stone-200 sm:text-base">
                Protected by revocable <code className="text-amber-200">HttpOnly</code> sessions, CSRF origin validation, upload magic-byte defense, rate limiting, and strict tenant isolation.
              </p>
              <div className="grid max-w-md grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <div className="flex items-start gap-2.5 text-xs text-stone-200">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                  <span>Zero JWTs stored in localStorage or sessionStorage.</span>
                </div>
                <div className="flex items-start gap-2.5 text-xs text-stone-200">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
                  <span>Proxy-aware rate limiting &amp; XXE/HTML upload blocking live.</span>
                </div>
              </div>
            </div>

            {/* Chamfered Sanctum Portal Auth Console with glowing corner reticles */}
            <div className="lg:col-span-6">
              <div className="relative mx-auto w-full max-w-md lg:ml-auto">
                {/* Architectural outer champagne-to-aurora glow frame */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-[2px] opacity-95"
                  style={{
                    background:
                      'linear-gradient(135deg, rgba(232,197,158,0.92) 0%, rgba(94,234,212,0.5) 50%, rgba(167,184,255,0.85) 100%)',
                    clipPath: 'polygon(22px 0, 100% 0, 100% calc(100% - 22px), calc(100% - 22px) 100%, 0 100%, 0 22px)',
                  }}
                />
                {/* Corner Reticle Brackets */}
                <span aria-hidden="true" className="pointer-events-none absolute -top-2.5 -left-2.5 h-5 w-5 border-l-2 border-t-2 border-[#e8c59e]" />
                <span aria-hidden="true" className="pointer-events-none absolute -top-2.5 -right-2.5 h-5 w-5 border-r-2 border-t-2 border-[#5eead4]" />
                <span aria-hidden="true" className="pointer-events-none absolute -bottom-2.5 -left-2.5 h-5 w-5 border-l-2 border-b-2 border-[#5eead4]" />
                <span aria-hidden="true" className="pointer-events-none absolute -bottom-2.5 -right-2.5 h-5 w-5 border-r-2 border-b-2 border-[#e8c59e]" />

                <div
                  className="relative bg-[#050814]/94 p-7 shadow-2xl sm:p-8"
                  style={{
                    clipPath: 'polygon(21px 0, 100% 0, 100% calc(100% - 21px), calc(100% - 21px) 100%, 0 100%, 0 21px)',
                  }}
                >
                  <div className="flex items-center justify-between border-b border-white/[0.1] pb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (mode === 'register') {
                              setMode('login');
                              setAuthErr(null);
                            } else {
                              goBackChapter();
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-stone-300 transition hover:border-[#e8c59e]/60 hover:text-white cursor-pointer"
                        >
                          <ArrowLeft className="h-2.5 w-2.5" aria-hidden="true" />
                          {mode === 'register' ? 'Back to Sign In' : 'Back'}
                        </button>
                        <div className="font-mono text-[10px] uppercase tracking-[0.26em] text-[#5eead4]">
                          BC1 · Sanctum Gate
                        </div>
                      </div>
                      <h3 className="mt-1.5 font-display text-2xl font-extrabold tracking-tight text-[#f5ede2]">
                        {mode === 'login' ? 'Sign In' : 'Create Account'}
                      </h3>
                    </div>
                    <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#e8c59e]">
                      HttpOnly Auth
                    </span>
                  </div>

                  <div className="mt-5 grid grid-cols-2 border border-white/15 bg-[#03050c] p-1 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setAuthErr(null);
                      }}
                      className={`py-2 uppercase tracking-[0.12em] transition cursor-pointer ${
                        mode === 'login'
                          ? 'bg-[#e8c59e] text-[#03050c]'
                          : 'text-stone-400 hover:text-[#f5ede2]'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        setAcceptedTerms(false);
                        setAuthErr(null);
                      }}
                      className={`py-2 uppercase tracking-[0.12em] transition cursor-pointer ${
                        mode === 'register'
                          ? 'bg-[#5eead4] text-[#03050c]'
                          : 'text-stone-400 hover:text-[#f5ede2]'
                      }`}
                    >
                      Register
                    </button>
                  </div>

                  {authErr && (
                    <div
                      role="alert"
                      className="mt-4 border border-rose-500/50 bg-rose-950/70 p-3 text-xs text-rose-200"
                    >
                      {authErr}
                    </div>
                  )}

                  <form onSubmit={onSubmit} className="mt-5 space-y-3.5 text-xs">
                    {mode === 'register' && (
                      <div>
                        <label htmlFor="auth-biz" className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.18em] text-stone-300">
                          Business Name
                        </label>
                        <input
                          id="auth-biz"
                          required
                          minLength={2}
                          maxLength={100}
                          value={businessName}
                          onChange={(e) => setBusinessName(e.target.value)}
                          placeholder="Priya's Glow Salon & Spa"
                          className="w-full border border-white/15 bg-[#040712] px-3.5 py-2.5 text-sm text-[#f4f1ea] placeholder:text-stone-500 focus:border-amber-400"
                        />
                      </div>
                    )}
                    <div>
                      <label htmlFor="auth-email" className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.18em] text-stone-300">
                        Email Address
                      </label>
                      <input
                        id="auth-email"
                        type="email"
                        required
                        maxLength={200}
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@business.in"
                        className="w-full border border-white/15 bg-[#040712] px-3.5 py-2.5 text-sm text-[#f4f1ea] placeholder:text-stone-500 focus:border-amber-400"
                      />
                    </div>
                    <div>
                      <label htmlFor="auth-password" className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.18em] text-stone-300">
                        Password
                      </label>
                      <input
                        id="auth-password"
                        type="password"
                        required
                        minLength={mode === 'register' ? 8 : 6}
                        maxLength={200}
                        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full border border-white/15 bg-[#040712] px-3.5 py-2.5 text-sm text-[#f4f1ea] placeholder:text-stone-500 focus:border-amber-400"
                      />
                    </div>
                    {mode === 'register' && (
                      <label className="flex items-start gap-2.5 border border-white/10 bg-[#03050c]/85 p-3 text-[11px] leading-relaxed text-stone-300 cursor-pointer">
                        <input
                          id="auth-terms"
                          type="checkbox"
                          required
                          checked={acceptedTerms}
                          onChange={(e) => setAcceptedTerms(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#5eead4] cursor-pointer"
                        />
                        <span>
                          I am 18+ and authorized for this business. I explicitly accept the{' '}
                          <button
                            type="button"
                            onClick={() => setLegalTab('terms')}
                            className="underline decoration-white/35 underline-offset-2 text-[#f5ede2] hover:text-[#e8c59e] cursor-pointer"
                          >
                            Terms &amp; Conditions
                          </button>{' '}
                          and{' '}
                          <button
                            type="button"
                            onClick={() => setLegalTab('privacy')}
                            className="underline decoration-white/35 underline-offset-2 text-[#f5ede2] hover:text-[#5eead4] cursor-pointer"
                          >
                            Privacy Policy
                          </button>{' '}
                          (v2026-12-20). Consent timestamp is recorded in my tamper-evident audit log.
                        </span>
                      </label>
                    )}
                    <button
                      type="submit"
                      disabled={authBusy || (mode === 'register' && !acceptedTerms)}
                      className="bc-shimmer-btn mt-2 w-full bg-gradient-to-r from-[#e8c59e] via-[#f6dfc2] to-[#5eead4] py-3.5 font-mono text-xs font-bold uppercase tracking-[0.2em] text-[#03050c] transition hover:brightness-110 disabled:opacity-45 cursor-pointer"
                      style={{
                        clipPath: 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)',
                      }}
                    >
                      {authBusy ? 'Authenticating...' : mode === 'login' ? 'Authorize & Enter →' : 'Create Vault Account →'}
                    </button>
                    {mode === 'login' && (
                      <p className="pt-1 text-center text-[11px] text-stone-400">
                        Review our{' '}
                        <button
                          type="button"
                          onClick={() => setLegalTab('terms')}
                          className="underline decoration-white/30 underline-offset-2 text-stone-200 hover:text-[#e8c59e] cursor-pointer"
                        >
                          Terms
                        </button>
                        ,{' '}
                        <button
                          type="button"
                          onClick={() => setLegalTab('privacy')}
                          className="underline decoration-white/30 underline-offset-2 text-stone-200 hover:text-[#5eead4] cursor-pointer"
                        >
                          Privacy Policy
                        </button>{' '}
                        &amp;{' '}
                        <button
                          type="button"
                          onClick={() => setLegalTab('cookies')}
                          className="underline decoration-white/30 underline-offset-2 text-stone-200 hover:text-[#e8c59e] cursor-pointer"
                        >
                          Cookie Notice
                        </button>
                        . Not legal advice.
                      </p>
                    )}
                  </form>

                  {demoMode && (
                    <div className="mt-5 space-y-2 border-t border-white/[0.1] pt-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-amber-400">
                          Synthetic Demo Personas
                        </span>
                        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-stone-400">
                          No Real PII
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onQuickFill('priya@salon-demo.in', 'DemoPass123!')}
                        className="w-full border border-white/[0.1] bg-[#040712] px-3.5 py-2 text-left text-stone-200 transition hover:border-amber-400/70 cursor-pointer"
                      >
                        <span className="font-semibold text-[#f4f1ea]">Salon Owner:</span>{' '}
                        <code className="text-stone-400">priya@salon-demo.in</code>
                      </button>
                      <button
                        type="button"
                        onClick={() => onQuickFill('analyst@salon-demo.in', 'AnalystPass123!')}
                        className="w-full border border-white/[0.1] bg-[#040712] px-3.5 py-2 text-left text-stone-200 transition hover:border-sky-400/70 cursor-pointer"
                      >
                        <span className="font-semibold text-[#f4f1ea]">Salon Analyst:</span>{' '}
                        <code className="text-stone-400">analyst@salon-demo.in</code>
                      </button>
                      <button
                        type="button"
                        onClick={() => onQuickFill('dr.rao@apex-clinic.in', 'ClinicPass123!')}
                        className="w-full border border-white/[0.1] bg-[#040712] px-3.5 py-2 text-left text-stone-200 transition hover:border-amber-400/70 cursor-pointer"
                      >
                        <span className="font-semibold text-[#f4f1ea]">Tenant B (Isolated):</span>{' '}
                        <code className="text-stone-400">dr.rao@apex-clinic.in</code>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <footer className="mx-auto mt-16 flex w-full max-w-7xl flex-col items-start justify-between gap-4 border-t border-white/[0.1] pt-6 text-xs text-stone-300 md:flex-row md:items-center">
            <div className="flex flex-wrap items-center gap-4">
              <span className="font-display font-bold text-[#f4f1ea]">BreachClock</span>
              <button
                type="button"
                onClick={() => setLegalTab('terms')}
                className="transition hover:text-amber-300 cursor-pointer"
              >
                Terms &amp; Conditions
              </button>
              <button
                type="button"
                onClick={() => setLegalTab('privacy')}
                className="transition hover:text-amber-300 cursor-pointer"
              >
                Privacy Policy
              </button>
              <button
                type="button"
                onClick={() => setLegalTab('cookies')}
                className="transition hover:text-amber-300 cursor-pointer"
              >
                Cookies
              </button>
            </div>
            <p className="max-w-lg text-left text-[11px] leading-relaxed text-stone-400 md:text-right">
              Machine-drafted breach records for human &amp; legal review — NOT legal advice, NOT compliance certification, and does NOT auto-submit to the Data Protection Board. Demo data is synthetic.
            </p>
          </footer>
        </section>
      </main>

      <CookieNotice onOpenPolicy={(tab) => setLegalTab(tab)} />
      <LegalModal
        openTab={legalTab}
        onClose={() => setLegalTab(null)}
        onChangeTab={(tab) => setLegalTab(tab)}
      />
    </div>
  );
}
