import { useCallback, useEffect, useState } from 'react';
import { isSafeHttpUrl } from '@enformesis/shared';
import type { FocusModeState, FocusScope } from '../../lib/focusMode';
import type {
  CaptureMessageResponse,
  FlushCapturesResponse,
  LookupMessageResponse,
  PairExchangeResponse,
  StatusResponse,
} from '../../lib/messages';
import {
  DEFAULT_EXT_SETTINGS,
  readParaphrasePin,
  writeParaphrasePin,
  writeSettings,
  type ExtensionAuthState,
  type ExtensionSettings,
  type PendingParaphrasePin,
} from '../../lib/storage';
import { FocusModeCard } from './FocusModeCard';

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
  const [pinnedPhrase, setPinnedPhrase] = useState<PendingParaphrasePin | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [quickWord, setQuickWord] = useState('');
  const [busyAction, setBusyAction] = useState<'pair' | 'flush' | 'add' | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = async () => {
    const [tabs, res, pin] = await Promise.all([
      chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
        : Promise.resolve([]),
      chrome.runtime.sendMessage({ type: 'GET_STATUS' }) as Promise<StatusResponse>,
      readParaphrasePin(),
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
    setPinnedPhrase(pin);
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
        : Promise.resolve([]),
      chrome.runtime.sendMessage({ type: 'GET_STATUS' }),
      readParaphrasePin(),
    ]).then(([tabs, res, pin]) => {
      const typed = res as StatusResponse | undefined;
      if (!cancelled) {
        const activeTabId = typeof tabs[0]?.id === 'number' ? tabs[0].id : null;
        setCurrentTabId(activeTabId);
        if (typed) {
          setAuth(typed.auth);
          setSettings(typed.settings);
          setFocusMode(typed.focusMode ?? null);
          setApiOriginDraft(typed.settings.apiOrigin);
          setPendingCaptures(typed.pendingCaptures ?? 0);
        }
        setPinnedPhrase(pin);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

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
            ? `Connected! Synced ${res.flushedCount} saved item${res.flushedCount === 1 ? '' : 's'} to your account.`
            : 'Connected! Saved words now sync across your devices.',
        );
        await loadStatus();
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
      await loadStatus();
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

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction || !quickWord.trim()) return;
    setBusyAction('add');
    setErrorMsg(null);
    setStatusMsg('Looking up & saving…');
    try {
      const lookup = (await chrome.runtime.sendMessage({
        type: 'LOOKUP_TERM',
        term: quickWord.trim(),
      })) as LookupMessageResponse;

      const cap = (await chrome.runtime.sendMessage({
        type: 'CAPTURE_VOCAB',
        term: quickWord.trim(),
        lookup: lookup?.ok ? lookup.data : null,
        contextSentence: '',
        sourceSite: 'extension-popup',
        sourceTitle: 'Quick Add',
        sourceUrl: '',
      })) as CaptureMessageResponse;

      if (cap?.ok) {
        setQuickWord('');
        setStatusMsg(cap.message);
      } else {
        setErrorMsg(cap?.error || 'Failed to save word.');
      }
      await loadStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add word.');
    } finally {
      setBusyAction(null);
    }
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

  const updateSetting = async <K extends keyof ExtensionSettings>(
    key: K,
    value: ExtensionSettings[K],
  ) => {
    const next = await writeSettings({ [key]: value });
    setSettings(next);
  };

  return (
    <div className="wrap">
      <div className="header">
        <div className="brand">
          <div className="logo">E</div>
          <div>
            <div className="title">Enformesis</div>
            <div className="sub">IELTS Study Companion</div>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sec"
          onClick={() => {
            void chrome.tabs.create({ url: settings.pwaOrigin });
          }}
        >
          Open App
        </button>
      </div>

      {/* Pairing / Account */}
      <div className="box">
        {auth.user ? (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontWeight: 600 }}>{auth.user.display_name}</div>
                <div className="sub">{auth.user.email}</div>
              </div>
              <button
                type="button"
                className="btn btn-sec"
                onClick={() => {
                  void (async () => {
                    await chrome.runtime.sendMessage({ type: 'DISCONNECT' });
                    await loadStatus();
                  })();
                }}
              >
                Disconnect
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              void handlePair(e);
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <div className="sub">Enter a connect code from the Enformesis app:</div>
            <div className="row">
              <input
                className="input"
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value)}
                placeholder="8-character code"
              />
              <button type="submit" disabled={busyAction !== null} className="btn btn-primary">
                {busyAction === 'pair' ? 'Connecting…' : 'Connect'}
              </button>
            </div>
            <button
              type="button"
              className="btn btn-sec"
              onClick={() => {
                void chrome.tabs.create({
                  url: `${settings.pwaOrigin.replace(/\/+$/, '')}/pair`,
                });
              }}
            >
              Get Connect Code →
            </button>
          </form>
        )}
      </div>

      {/* Focus Mode */}
      <FocusModeCard
        focusMode={focusMode}
        currentTabId={currentTabId}
        defaultScope={settings.defaultFocusScope}
        doubleClickEnabled={settings.doubleClickEnabled}
        onUpdate={handleFocusUpdate}
        onStatus={setStatusMsg}
        onError={setErrorMsg}
      />

      {/* Active Paraphrase Pin */}
      {pinnedPhrase && (
        <div className="box">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 12 }}>📌 Pinned for Paraphrase Pair</div>
              <div
                className="sub"
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                “{pinnedPhrase.phrase}”
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sec"
              onClick={() => {
                void writeParaphrasePin(null).then(() => {
                  setPinnedPhrase(null);
                  setStatusMsg('Cleared pinned paraphrase phrase.');
                });
              }}
            >
              Unpin
            </button>
          </div>
        </div>
      )}

      {/* Pending Offline Captures */}
      {pendingCaptures > 0 && (
        <div className="box">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 12 }}>
                {pendingCaptures} item{pendingCaptures === 1 ? '' : 's'} waiting to sync
              </div>
              <div className="sub">
                {auth.user ? 'Ready to sync to your account' : 'Connect your account above to sync'}
              </div>
            </div>
            {auth.user && (
              <button
                type="button"
                disabled={busyAction !== null}
                className="btn btn-primary"
                onClick={() => void handleFlushPending()}
              >
                {busyAction === 'flush' ? 'Syncing…' : 'Sync Now'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Quick Word Save */}
      <form
        className="box"
        onSubmit={(e) => {
          void handleQuickAdd(e);
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 12 }}>Quick Add Word</div>
        <div className="row">
          <input
            className="input"
            value={quickWord}
            onChange={(e) => setQuickWord(e.target.value)}
            placeholder="e.g. ubiquitous, itinerary..."
          />
          <button type="submit" disabled={busyAction !== null} className="btn btn-primary">
            {busyAction === 'add' ? '…' : 'Add'}
          </button>
        </div>
      </form>

      {/* Settings */}
      <div className="box">
        <label className="toggle-row">
          <span>Double-click lookup on any page</span>
          <input
            type="checkbox"
            checked={settings.doubleClickEnabled}
            onChange={(e) => void updateSetting('doubleClickEnabled', e.target.checked)}
          />
        </label>
        <label className="toggle-row">
          <span>Show Vietnamese meanings</span>
          <input
            type="checkbox"
            checked={settings.showVietnamese}
            onChange={(e) => void updateSetting('showVietnamese', e.target.checked)}
          />
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
          <span className="sub">Server Address (Advanced)</span>
          <div className="row">
            <input
              className="input"
              value={apiOriginDraft}
              onChange={(e) => setApiOriginDraft(e.target.value)}
              onBlur={() => void commitApiOrigin()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitApiOrigin();
                }
              }}
              placeholder="http://localhost:8787"
            />
            <button type="button" className="btn btn-sec" onClick={() => void commitApiOrigin()}>
              Save
            </button>
          </div>
        </div>
      </div>

      {statusMsg && <p className="msg">{statusMsg}</p>}
      {errorMsg && <p className="err">{errorMsg}</p>}
    </div>
  );
}
