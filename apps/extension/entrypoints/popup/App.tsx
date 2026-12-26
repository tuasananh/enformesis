import { useEffect, useState } from 'react';
import type {
  CaptureMessageResponse,
  FlushCapturesResponse,
  LookupMessageResponse,
  PairExchangeResponse,
  StatusResponse,
} from '../../lib/messages';
import {
  DEFAULT_EXT_SETTINGS,
  writeSettings,
  type ExtensionAuthState,
  type ExtensionSettings,
} from '../../lib/storage';

export function PopupApp() {
  const [auth, setAuth] = useState<ExtensionAuthState>({
    accessToken: null,
    refreshToken: null,
    user: null,
  });
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_EXT_SETTINGS);
  const [pendingCaptures, setPendingCaptures] = useState(0);
  const [pairCode, setPairCode] = useState('');
  const [quickWord, setQuickWord] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = async () => {
    const res = (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })) as StatusResponse;
    if (res) {
      setAuth(res.auth);
      setSettings(res.settings);
      setPendingCaptures(res.pendingCaptures ?? 0);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void chrome.runtime.sendMessage({ type: 'GET_STATUS' }).then((res) => {
      const typed = res as StatusResponse | undefined;
      if (!cancelled && typed) {
        setAuth(typed.auth);
        setSettings(typed.settings);
        setPendingCaptures(typed.pendingCaptures ?? 0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const res = (await chrome.runtime.sendMessage({
      type: 'PAIR_EXCHANGE',
      pairCode: pairCode.trim(),
    })) as PairExchangeResponse;
    if (res?.ok) {
      setPairCode('');
      setStatusMsg(
        res.flushedCount > 0
          ? `Paired! Synced ${res.flushedCount} queued capture${res.flushedCount === 1 ? '' : 's'} to your iPhone PWA.`
          : 'Paired! Captures now sync straight to your iPhone PWA.',
      );
      await loadStatus();
    } else {
      setErrorMsg(res?.error || 'Invalid or expired pairing code.');
    }
  };

  const handleFlushPending = async () => {
    setErrorMsg(null);
    setStatusMsg('Syncing queued captures…');
    const res = (await chrome.runtime.sendMessage({
      type: 'FLUSH_PENDING_CAPTURES',
    })) as FlushCapturesResponse;
    await loadStatus();
    if (res?.flushed > 0) {
      setStatusMsg(
        `Synced ${res.flushed} queued capture${res.flushed === 1 ? '' : 's'}${res.remaining > 0 ? ` (${res.remaining} left)` : ''}.`,
      );
    } else if (res?.remaining > 0) {
      setErrorMsg('Still offline or unreachable — captures remain safely queued.');
    } else {
      setStatusMsg('All captures synced.');
    }
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickWord.trim()) return;
    setErrorMsg(null);
    setStatusMsg('Looking up & saving…');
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
      await loadStatus();
    } else {
      setErrorMsg(cap?.error || 'Failed to save word.');
      await loadStatus();
    }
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
            <div className="sub">IELTS FSRS Companion</div>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sec"
          onClick={() => chrome.tabs.create({ url: settings.pwaOrigin })}
        >
          Open PWA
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
            <div className="sub">
              Open <strong>/pair</strong> in Enformesis PWA to get a 2-min code:
            </div>
            <div className="row">
              <input
                className="input"
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value)}
                placeholder="8-char pairing code"
              />
              <button type="submit" className="btn btn-primary">
                Pair
              </button>
            </div>
            <button
              type="button"
              className="btn btn-sec"
              onClick={() =>
                chrome.tabs.create({ url: `${settings.pwaOrigin.replace(/\/+$/, '')}/pair` })
              }
            >
              Get Pairing Code →
            </button>
          </form>
        )}
      </div>

      {/* Pending Offline Captures */}
      {pendingCaptures > 0 && (
        <div className="box">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 12 }}>
                {pendingCaptures} queued capture{pendingCaptures === 1 ? '' : 's'}
              </div>
              <div className="sub">
                {auth.user ? 'Waiting to sync to cloud' : 'Pair above to sync to your iPhone PWA'}
              </div>
            </div>
            {auth.user && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleFlushPending()}
              >
                Sync Now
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
          <button type="submit" className="btn btn-primary">
            Add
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
          <span>Quiet during Study4 timed tests (hold Shift)</span>
          <input
            type="checkbox"
            checked={settings.study4QuietInExamMode}
            onChange={(e) => void updateSetting('study4QuietInExamMode', e.target.checked)}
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
          <span className="sub">API / PWA Origin</span>
          <input
            className="input"
            value={settings.apiOrigin}
            onChange={(e) => {
              const val = e.target.value;
              const isLocalApi = val.includes('localhost:8787') || val.includes('127.0.0.1:8787');
              void writeSettings({
                apiOrigin: val,
                pwaOrigin: isLocalApi ? 'http://localhost:5173' : val,
              }).then(setSettings);
            }}
            placeholder="http://localhost:8787"
          />
        </div>
      </div>

      {statusMsg && <p className="msg">{statusMsg}</p>}
      {errorMsg && <p className="err">{errorMsg}</p>}
    </div>
  );
}
