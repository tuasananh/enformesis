import { useEffect, useRef, useState } from 'react';
import { Check, Compass, Copy, Download, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { dismissPwaInstallBanner, triggerPwaInstall, usePwaInstall } from '../lib/pwaInstall';
import { useUiStore } from '../store/uiStore';

function IosInstallDialogContent({ onClose }: { onClose: () => void }) {
  const showToast = useUiStore((s) => s.showToast);
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, [onClose]);

  const handleCopyLink = async () => {
    const url = window.location.href;
    if (!navigator.clipboard?.writeText) {
      showToast('Copy the URL from your address bar and open it in Safari.');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      showToast('Link copied — paste it into Safari.');
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 2000);
    } catch {
      showToast('Could not copy link. Copy the URL from your address bar.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-install-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-4 backdrop-blur-xs sm:items-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-5 text-ink shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="ios-install-title" className="text-base font-semibold tracking-tight">
              Install Enformesis
            </h2>
            <p className="mt-1 text-xs text-stone-muted dark:text-slate-400">
              Add to your Home Screen for full-screen, offline-ready study.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install instructions"
            className="rounded-lg p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ol className="mt-4 space-y-3 text-xs text-stone-700 dark:text-slate-300">
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300">
              <Compass className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1 pt-0.5 leading-relaxed">
              <div>
                Open this page in <strong className="font-semibold">Safari</strong>{' '}
                <span className="text-stone-muted dark:text-slate-400">
                  (Brave and in-app browsers don&apos;t show the install option).
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  void handleCopyLink();
                }}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-ink transition hover:bg-stone-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    Copied link
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy link
                  </>
                )}
              </button>
            </div>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300">
              <Share className="h-3.5 w-3.5" />
            </span>
            <span className="pt-0.5 leading-relaxed">
              Tap the <strong className="font-semibold">Share</strong> button in Safari&apos;s
              toolbar.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300">
              <PlusSquare className="h-3.5 w-3.5" />
            </span>
            <span className="pt-0.5 leading-relaxed">
              Scroll down, tap <strong className="font-semibold">Add to Home Screen</strong>, then
              tap <strong className="font-semibold">Add</strong>.
            </span>
          </li>
        </ol>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 w-full rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-800"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

function IosInstallModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <IosInstallDialogContent onClose={onClose} />;
}

function useInstallTrigger() {
  const state = usePwaInstall();
  const showToast = useUiStore((s) => s.showToast);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);

  const handleInstall = async () => {
    try {
      const outcome = await triggerPwaInstall();
      if (outcome === 'accepted') {
        showToast('Enformesis installed on this device.');
      } else if (outcome === 'ios-manual') {
        setIosGuideOpen(true);
      }
    } catch {
      showToast('Could not open install prompt. Try your browser menu.');
    }
  };

  return {
    ...state,
    iosGuideOpen,
    closeIosGuide: () => setIosGuideOpen(false),
    handleInstall,
  };
}

export function SidebarInstallPrompt() {
  const { canInstall, dismissed, iosGuideOpen, closeIosGuide, handleInstall } = useInstallTrigger();

  if (!canInstall || dismissed) return null;

  return (
    <>
      <div className="flex items-center gap-1 rounded-xl border border-indigo-200/80 bg-oxford-soft/70 p-1 dark:border-indigo-900/70 dark:bg-indigo-950/40">
        <button
          type="button"
          onClick={() => {
            void handleInstall();
          }}
          className="flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold text-oxford transition hover:bg-oxford-soft dark:text-indigo-300 dark:hover:bg-indigo-950/80"
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span>Install App</span>
        </button>
        <button
          type="button"
          onClick={dismissPwaInstallBanner}
          aria-label="Dismiss install prompt"
          className="rounded-lg p-1.5 text-indigo-500/80 transition hover:bg-oxford-soft hover:text-oxford dark:text-indigo-400 dark:hover:bg-indigo-950/80"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <IosInstallModal open={iosGuideOpen} onClose={closeIosGuide} />
    </>
  );
}

export function MobileInstallBanner() {
  const { canInstall, dismissed, iosGuideOpen, closeIosGuide, handleInstall } = useInstallTrigger();

  if (!canInstall || dismissed) return null;

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-2 rounded-2xl border border-indigo-200/80 bg-oxford-soft/70 px-3.5 py-2.5 md:hidden dark:border-indigo-900/70 dark:bg-indigo-950/40">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-oxford text-white">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-ink dark:text-slate-100">
              Install Enformesis
            </div>
            <div className="truncate text-[11px] text-stone-muted dark:text-slate-400">
              Faster launch &amp; full-screen offline study
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void handleInstall();
            }}
            className="inline-flex items-center gap-1 rounded-xl bg-oxford px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-800"
          >
            <Download className="h-3.5 w-3.5" />
            Install
          </button>
          <button
            type="button"
            onClick={dismissPwaInstallBanner}
            aria-label="Dismiss install banner"
            className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/70 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <IosInstallModal open={iosGuideOpen} onClose={closeIosGuide} />
    </>
  );
}

export function SettingsInstallSection() {
  const { canInstall, isIos, iosGuideOpen, closeIosGuide, handleInstall } = useInstallTrigger();

  if (!canInstall) return null;

  return (
    <>
      <section className="flex items-center justify-between gap-4 rounded-2xl border border-stone-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300">
            <Smartphone className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold">Install App</h2>
            <p className="mt-0.5 text-xs text-stone-muted dark:text-slate-400">
              {isIos
                ? 'Add Enformesis to your Home Screen for full-screen, offline-ready study.'
                : 'Install Enformesis on this device for full-screen, offline-ready study.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            void handleInstall();
          }}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-oxford px-3.5 py-2 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-indigo-800"
        >
          <Download className="h-3.5 w-3.5" />
          {isIos ? 'How to Install' : 'Install App'}
        </button>
      </section>
      <IosInstallModal open={iosGuideOpen} onClose={closeIosGuide} />
    </>
  );
}
