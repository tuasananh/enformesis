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
  DEFAULT_EXT_SETTINGS,
  writeSettings,
  type ExtensionAuthState,
  type ExtensionSettings,
} from '../../lib/storage';
import { FocusModeCard } from './FocusModeCard';
import { AccountDrawer, BottomDock, SettingsDrawer, type ActiveDrawer } from './PopupDrawers';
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
  const { setRecentLookups, clearSearch, goBack, stack, query } = search;

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
        : Promise.resolve([]),
      chrome.runtime.sendMessage({ type: 'GET_STATUS' }),
      readRecentLookups().catch(() => []),
    ]).then(([tabs, res, recent]) => {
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
    });

    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);

    return () => {
      cancelled = true;
      window.clearTimeout(focusTimer);
    };
  }, [setRecentLookups]);

  const handleClearSearch = useCallback(() => {
    clearSearch();
    setStatusMsg(null);
    setErrorMsg(null);
    searchInputRef.current?.focus();
  }, [clearSearch]);

  // Global popup shortcuts: Escape closes drawer/clears, Backspace / Alt+Left navigates history
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
    const trimmed = apiOriginDraft.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === settings.apiOrigin) return;
    if (!isSafeHttpUrl(trimmed)) {
      setErrorMsg('Server address must start with http:// or https://');
      setApiOriginDraft(settings.apiOrigin);
      return;
    }
    setErrorMsg(null);
    const isLocalApi = trimmed.includes('localhost:8787') || trimmed.includes('127.0.0.1:8787');
    const next = await writeSettings({
      apiOrigin: trimmed,
      pwaOrigin: isLocalApi ? 'http://localhost:5173' : trimmed,
    });
    setSettings(next);
    setStatusMsg(`Updated server address to ${trimmed}`);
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
      {/* Spotlight Search Bar */}
      <header className="spotlight-bar">
        <button
          type="button"
          className="logo-btn"
          title="Enformesis — Reset search"
          onClick={handleClearSearch}
        >
          E
        </button>

        <form
          className="search-form"
          onSubmit={(e) => {
            e.preventDefault();
            search.startFreshLookup(search.query);
          }}
        >
          <span className="search-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            ref={searchInputRef}
            type="text"
            className="search-input"
            maxLength={80}
            value={search.query}
            onChange={(e) => search.setQuery(e.target.value)}
            placeholder="Look up or save any word…"
            aria-label="Search vocabulary"
            autoComplete="off"
            spellCheck={false}
          />
          {(search.query.length > 0 || search.stack.length > 0) && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={handleClearSearch}
            >
              ✕
            </button>
          )}
        </form>

        <button
          type="button"
          className="open-app-btn"
          title="Open Enformesis Web App"
          aria-label="Open Enformesis Web App"
          onClick={() => {
            void chrome.tabs.create({ url: settings.pwaOrigin });
          }}
        >
          ↗
        </button>
      </header>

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
