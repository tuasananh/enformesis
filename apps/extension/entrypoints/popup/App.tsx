import { useCallback, useEffect, useRef, useState } from 'react';
import { isSafeHttpUrl } from '@enformesis/shared';
import type { FocusModeState, FocusScope } from '../../lib/focusMode';
import type {
  FlushCapturesResponse,
  PairExchangeResponse,
  StatusResponse,
} from '../../lib/messages';
import { readRecentLookups } from '../../lib/recentLookups';
import {
  clearAuth,
  consumePendingContextLookup,
  DEFAULT_EXT_SETTINGS,
  PENDING_CONTEXT_LOOKUP_KEY,
  writeSettings,
  type ExtensionAuthState,
  type ExtensionSettings,
} from '../../lib/storage';
import { FocusModeCard } from './FocusModeCard';
import { AccountDrawer, BottomDock, SettingsDrawer, type ActiveDrawer } from './PopupDrawers';
import { SpotlightSearchBar } from './SpotlightSearchBar';
import { usePopupSearch } from './usePopupSearch';
import { VocabSearchPanel } from './VocabSearchPanel';

export function PopupApp() {
  const [auth, setAuth] = useState<ExtensionAuthState>({
    accessToken: null,
    refreshToken: null,
    user: null,
  });
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_EXT_SETTINGS);
  const [focusMode, setFocusMode] = useState<FocusModeState | null>(null);
  const [currentTabId, setCurrentTabId] = useState<number | null>(null);
  const [apiOriginDraft, setApiOriginDraft] = useState(DEFAULT_EXT_SETTINGS.apiOrigin);
  const [pendingCaptures, setPendingCaptures] = useState(0);

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [pairCode, setPairCode] = useState('');
  const [busyAction, setBusyAction] = useState<'pair' | 'flush' | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const refreshStatusAndRecent = useCallback(async () => {
    const [tabs, res, recent] = await Promise.all([
      chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
        : Promise.resolve([]),
      chrome.runtime.sendMessage({ type: 'GET_STATUS' }) as Promise<StatusResponse>,
      readRecentLookups().catch(() => []),
    ]);
    const activeTabId = typeof tabs[0]?.id === 'number' ? tabs[0].id : null;
    setCurrentTabId(activeTabId);
    if (res) {
      setAuth(res.auth);
      setSettings(res.settings);
      setFocusMode(res.focusMode ?? null);
      setApiOriginDraft(res.settings.apiOrigin);
      setPendingCaptures(res.pendingCaptures ?? 0);
    }
    return recent;
  }, []);

  const handleBeforeFreshLookup = useCallback(() => {
    setActiveDrawer(null);
    setStatusMsg(null);
    setErrorMsg(null);
  }, []);

  const search = usePopupSearch({
    onBeforeFreshLookup: handleBeforeFreshLookup,
    onStatusReload: async () => {
      await refreshStatusAndRecent();
    },
    onError: setErrorMsg,
  });
  const { setRecentLookups, clearSearch, goBack, stack, query, startFreshLookup } = search;

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
        : Promise.resolve([]),
      chrome.runtime.sendMessage({ type: 'GET_STATUS' }),
      readRecentLookups().catch(() => []),
      consumePendingContextLookup().catch(() => null),
    ]).then(([tabs, res, recent, pendingLookup]) => {
      const typed = res as StatusResponse | undefined;
      if (cancelled) return;
      const activeTabId = typeof tabs[0]?.id === 'number' ? tabs[0].id : null;
      setCurrentTabId(activeTabId);
      setRecentLookups(recent);
      if (typed) {
        setAuth(typed.auth);
        setSettings(typed.settings);
        setFocusMode(typed.focusMode ?? null);
        setApiOriginDraft(typed.settings.apiOrigin);
        setPendingCaptures(typed.pendingCaptures ?? 0);
      }
      if (pendingLookup) {
        startFreshLookup(pendingLookup.term, {
          sourceSite: pendingLookup.sourceSite,
          sourceTitle: pendingLookup.sourceTitle,
          sourceUrl: pendingLookup.sourceUrl,
        });
      }
    });

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (
        (areaName === 'session' || areaName === 'local') &&
        PENDING_CONTEXT_LOOKUP_KEY in changes &&
        changes[PENDING_CONTEXT_LOOKUP_KEY]?.newValue
      ) {
        void consumePendingContextLookup().then((pending) => {
          if (!cancelled && pending) {
            startFreshLookup(pending.term, {
              sourceSite: pending.sourceSite,
              sourceTitle: pending.sourceTitle,
              sourceUrl: pending.sourceUrl,
            });
          }
        });
      }
    };
    chrome.storage?.onChanged?.addListener(onStorageChange);

    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);

    return () => {
      cancelled = true;
      chrome.storage?.onChanged?.removeListener(onStorageChange);
      window.clearTimeout(focusTimer);
    };
  }, [setRecentLookups, startFreshLookup]);

  const handleClearSearch = useCallback(() => {
    clearSearch();
    setStatusMsg(null);
    setErrorMsg(null);
    searchInputRef.current?.focus();
  }, [clearSearch]);

  // Global popup shortcuts: Escape closes drawer/clears, Backspace / Alt+Left navigates history
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inEditable = tag === 'INPUT' || tag === 'TEXTAREA';

      if (e.key === 'Escape') {
        if (activeDrawer !== null) {
          e.preventDefault();
          setActiveDrawer(null);
          searchInputRef.current?.focus();
        } else if (stack.length > 0 || query.length > 0) {
          e.preventDefault();
          handleClearSearch();
        }
      } else if (
        stack.length > 1 &&
        ((e.key === 'Backspace' && !inEditable) || (e.key === 'ArrowLeft' && e.altKey))
      ) {
        e.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDrawer, stack.length, query.length, handleClearSearch, goBack]);

  const handleFocusUpdate = useCallback((next: FocusModeState | null, savedScope?: FocusScope) => {
    setFocusMode(next);
    if (savedScope) {
      setSettings((prev) => ({ ...prev, defaultFocusScope: savedScope }));
    }
  }, []);

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction || !pairCode.trim()) return;
    setBusyAction('pair');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'PAIR_EXCHANGE',
        pairCode: pairCode.trim(),
      })) as PairExchangeResponse;
      if (res?.ok) {
        setPairCode('');
        setStatusMsg(
          res.flushedCount > 0
            ? `Connected! Synced ${res.flushedCount} saved item${res.flushedCount === 1 ? '' : 's'}.`
            : 'Connected! Saved words now sync across your devices.',
        );
        await refreshStatusAndRecent();
      } else {
        setErrorMsg(res?.error || 'Invalid or expired code.');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Something went wrong. Try reloading the extension.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleFlushPending = async () => {
    if (busyAction) return;
    setBusyAction('flush');
    setErrorMsg(null);
    setStatusMsg('Syncing saved items…');
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'FLUSH_PENDING_CAPTURES',
      })) as FlushCapturesResponse;
      await refreshStatusAndRecent();
      if (res?.flushed > 0) {
        setStatusMsg(
          `Synced ${res.flushed} saved item${res.flushed === 1 ? '' : 's'}${res.remaining > 0 ? ` (${res.remaining} left)` : ''}.`,
        );
      } else if (res?.remaining > 0) {
        setErrorMsg('Still offline — your saved items are safe on this device.');
      } else {
        setStatusMsg('Everything is synced.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Couldn't sync saved items.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = () => {
    void (async () => {
      await chrome.runtime.sendMessage({ type: 'DISCONNECT' });
      setStatusMsg('Disconnected from account.');
      await refreshStatusAndRecent();
    })();
  };

  const commitApiOrigin = async () => {
    if (!import.meta.env.DEV) return;
    const trimmed = apiOriginDraft.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === settings.apiOrigin) return;
    if (!isSafeHttpUrl(trimmed)) {
      setErrorMsg('Server address must start with http:// or https://');
      setApiOriginDraft(settings.apiOrigin);
      return;
    }
    const parsed = new URL(trimmed);
    const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (!isLocalHost && parsed.protocol !== 'https:') {
      setErrorMsg('Remote server address must use https://');
      setApiOriginDraft(settings.apiOrigin);
      return;
    }
    setErrorMsg(null);
    // Clear stored auth tokens before switching origins so tokens are never sent to a different server
    await clearAuth();
    const isLocalApi = trimmed.includes('localhost:8787') || trimmed.includes('127.0.0.1:8787');
    const next = await writeSettings({
      apiOrigin: trimmed,
      pwaOrigin: isLocalApi ? 'http://localhost:5173' : trimmed,
    });
    setSettings(next);
    await refreshStatusAndRecent();
    setStatusMsg(`Updated server address to ${trimmed} (re-connect required)`);
  };

  const updateSetting = <K extends keyof ExtensionSettings>(
    key: K,
    value: ExtensionSettings[K],
  ) => {
    void writeSettings({ [key]: value }).then(setSettings);
  };

  const toggleDrawer = (drawer: Exclude<ActiveDrawer, null>) => {
    setStatusMsg(null);
    setErrorMsg(null);
    setActiveDrawer((prev) => (prev === drawer ? null : drawer));
  };

  return (
    <div className="popup-shell">
      <SpotlightSearchBar
        inputRef={searchInputRef}
        query={search.query}
        hasResults={search.stack.length > 0}
        showVietnamese={settings.showVietnamese}
        onQueryChange={search.setQuery}
        onSubmitLookup={search.startFreshLookup}
        onClear={handleClearSearch}
        onOpenWebApp={() => {
          void chrome.tabs.create({ url: settings.pwaOrigin });
        }}
      />

      {/* Main Search & Results Canvas */}
      <main className="popup-main">
        <VocabSearchPanel
          stack={search.stack}
          recentLookups={search.recentLookups}
          settings={settings}
          saving={search.saving}
          onSelectRecent={search.startFreshLookup}
          onClearRecent={search.clearRecent}
          onBack={search.goBack}
          onJumpFrame={search.jumpToFrame}
          onDrillWord={search.drillWord}
          onContextChange={search.updateFrameContext}
          onSaveFrame={(frame, keepExactForm) => {
            void search.saveFrame(frame, keepExactForm);
          }}
        />
      </main>

      {/* Transient Global Feedback */}
      {(statusMsg || errorMsg) && (
        <div className="feedback-strip">
          {statusMsg && <p className="msg">{statusMsg}</p>}
          {errorMsg && <p className="err">{errorMsg}</p>}
        </div>
      )}

      {/* Slide-Up Dock Drawers */}
      {activeDrawer === 'account' && (
        <AccountDrawer
          auth={auth}
          pwaOrigin={settings.pwaOrigin}
          pendingCaptures={pendingCaptures}
          pairCode={pairCode}
          busyAction={busyAction}
          onPairCodeChange={setPairCode}
          onPairSubmit={(e) => {
            void handlePair(e);
          }}
          onFlushPending={() => {
            void handleFlushPending();
          }}
          onDisconnect={handleDisconnect}
          onOpenPairPage={() => {
            void chrome.tabs.create({
              url: `${settings.pwaOrigin.replace(/\/+$/, '')}/pair`,
            });
          }}
          onClose={() => setActiveDrawer(null)}
        />
      )}

      {activeDrawer === 'focus' && (
        <div className="drawer drawer-focus">
          <div className="drawer-head">
            <span className="drawer-title">Focus Mode</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close drawer"
              onClick={() => setActiveDrawer(null)}
            >
              ✕
            </button>
          </div>
          <FocusModeCard
            focusMode={focusMode}
            currentTabId={currentTabId}
            defaultScope={settings.defaultFocusScope}
            doubleClickEnabled={settings.doubleClickEnabled}
            onUpdate={handleFocusUpdate}
            onStatus={setStatusMsg}
            onError={setErrorMsg}
          />
        </div>
      )}

      {activeDrawer === 'settings' && (
        <SettingsDrawer
          settings={settings}
          apiOriginDraft={apiOriginDraft}
          onApiOriginDraftChange={setApiOriginDraft}
          onCommitApiOrigin={() => {
            void commitApiOrigin();
          }}
          onUpdateSetting={updateSetting}
          onClose={() => setActiveDrawer(null)}
        />
      )}

      {/* Bottom Dock */}
      <BottomDock
        auth={auth}
        focusMode={focusMode}
        currentTabId={currentTabId}
        pendingCaptures={pendingCaptures}
        activeDrawer={activeDrawer}
        onToggleDrawer={toggleDrawer}
      />
    </div>
  );
}
