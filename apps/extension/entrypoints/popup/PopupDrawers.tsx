import { useEffect, useState } from 'react';
import type { FocusModeState } from '../../lib/focusMode';
import type { ExtensionAuthState, ExtensionSettings } from '../../lib/storage';

export type ActiveDrawer = 'account' | 'focus' | 'settings' | null;

function formatShortCountdown(endsAt: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.ceil((endsAt - nowMs) / 1000));
  const hours = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;
  if (hours > 0) {
    return `${hours}h${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export interface AccountDrawerProps {
  auth: ExtensionAuthState;
  pwaOrigin: string;
  pendingCaptures: number;
  pairCode: string;
  busyAction: 'pair' | 'flush' | null;
  onPairCodeChange: (value: string) => void;
  onPairSubmit: (e: React.FormEvent) => void;
  onFlushPending: () => void;
  onDisconnect: () => void;
  onOpenPairPage: () => void;
  onClose: () => void;
}

export function AccountDrawer({
  auth,
  pendingCaptures,
  pairCode,
  busyAction,
  onPairCodeChange,
  onPairSubmit,
  onFlushPending,
  onDisconnect,
  onOpenPairPage,
  onClose,
}: AccountDrawerProps) {
  return (
    <div className="drawer">
      <div className="drawer-head">
        <span className="drawer-title">Account &amp; Sync</span>
        <button type="button" className="icon-btn" aria-label="Close drawer" onClick={onClose}>
          ✕
        </button>
      </div>

      {pendingCaptures > 0 && (
        <div className="pending-banner">
          <div>
            <div className="pending-title">
              {pendingCaptures} item{pendingCaptures === 1 ? '' : 's'} waiting to sync
            </div>
            <div className="sub">
              {auth.user ? 'Ready to sync to your account' : 'Connect your account below to sync'}
            </div>
          </div>
          {auth.user && (
            <button
              type="button"
              disabled={busyAction !== null}
              className="btn btn-primary btn-sm"
              onClick={onFlushPending}
            >
              {busyAction === 'flush' ? 'Syncing…' : 'Sync'}
            </button>
          )}
        </div>
      )}

      {auth.user ? (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="account-info">
            <div className="account-name">{auth.user.display_name}</div>
            <div className="sub">{auth.user.email}</div>
          </div>
          <button type="button" className="btn btn-sec btn-sm" onClick={onDisconnect}>
            Disconnect
          </button>
        </div>
      ) : (
        <form onSubmit={onPairSubmit} className="drawer-form">
          <div className="sub">Enter a connect code from the Enformesis app:</div>
          <div className="row">
            <input
              className="input"
              value={pairCode}
              onChange={(e) => onPairCodeChange(e.target.value)}
              placeholder="8-character code"
            />
            <button type="submit" disabled={busyAction !== null} className="btn btn-primary">
              {busyAction === 'pair' ? 'Connecting…' : 'Connect'}
            </button>
          </div>
          <button type="button" className="btn btn-sec" onClick={onOpenPairPage}>
            Get Connect Code →
          </button>
        </form>
      )}
    </div>
  );
}

export interface SettingsDrawerProps {
  settings: ExtensionSettings;
  apiOriginDraft: string;
  onApiOriginDraftChange: (value: string) => void;
  onCommitApiOrigin: () => void;
  onUpdateSetting: <K extends keyof ExtensionSettings>(key: K, value: ExtensionSettings[K]) => void;
  onClose: () => void;
}

export function SettingsDrawer({
  settings,
  apiOriginDraft,
  onApiOriginDraftChange,
  onCommitApiOrigin,
  onUpdateSetting,
  onClose,
}: SettingsDrawerProps) {
  return (
    <div className="drawer">
      <div className="drawer-head">
        <span className="drawer-title">Settings</span>
        <button type="button" className="icon-btn" aria-label="Close drawer" onClick={onClose}>
          ✕
        </button>
      </div>

      <label className="toggle-row">
        <span>Double-click lookup on any page</span>
        <input
          type="checkbox"
          checked={settings.doubleClickEnabled}
          onChange={(e) => onUpdateSetting('doubleClickEnabled', e.target.checked)}
        />
      </label>

      <label className="toggle-row">
        <span>Show Vietnamese meanings</span>
        <input
          type="checkbox"
          checked={settings.showVietnamese}
          onChange={(e) => onUpdateSetting('showVietnamese', e.target.checked)}
        />
      </label>

      <div className="toggle-row">
        <span>Default accent</span>
        <div className="segmented" role="group" aria-label="Default pronunciation accent">
          <button
            type="button"
            className={settings.defaultAccent === 'uk' ? 'seg-btn seg-btn-active' : 'seg-btn'}
            onClick={() => onUpdateSetting('defaultAccent', 'uk')}
          >
            UK
          </button>
          <button
            type="button"
            className={settings.defaultAccent === 'us' ? 'seg-btn seg-btn-active' : 'seg-btn'}
            onClick={() => onUpdateSetting('defaultAccent', 'us')}
          >
            US
          </button>
        </div>
      </div>

      {import.meta.env.DEV && (
        <div className="server-field">
          <span className="sub">Server Address (Dev Only)</span>
          <div className="row">
            <input
              className="input"
              value={apiOriginDraft}
              onChange={(e) => onApiOriginDraftChange(e.target.value)}
              onBlur={onCommitApiOrigin}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onCommitApiOrigin();
                }
              }}
              placeholder="http://localhost:8787"
            />
            <button type="button" className="btn btn-sec btn-sm" onClick={onCommitApiOrigin}>
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface BottomDockProps {
  auth: ExtensionAuthState;
  focusMode: FocusModeState | null;
  currentTabId: number | null;
  pendingCaptures: number;
  activeDrawer: ActiveDrawer;
  onToggleDrawer: (drawer: Exclude<ActiveDrawer, null>) => void;
}

export function BottomDock({
  auth,
  focusMode,
  currentTabId,
  pendingCaptures,
  activeDrawer,
  onToggleDrawer,
}: BottomDockProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!focusMode || focusMode.endsAt === null) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [focusMode]);

  const isFocusOtherTab =
    focusMode !== null && focusMode.scope === 'tab' && focusMode.tabId !== currentTabId;
  const focusLabel = !focusMode
    ? 'Focus'
    : isFocusOtherTab
      ? 'Other tab'
      : focusMode.endsAt !== null
        ? formatShortCountdown(focusMode.endsAt, nowMs)
        : 'Focus ON';

  return (
    <footer className="dock">
      <button
        type="button"
        className={
          activeDrawer === 'account'
            ? 'dock-btn dock-account dock-btn-active'
            : 'dock-btn dock-account'
        }
        onClick={() => onToggleDrawer('account')}
        title={auth.user ? `Connected as ${auth.user.email}` : 'Connect your Enformesis account'}
      >
        <span className={auth.user ? 'status-dot status-dot-online' : 'status-dot'} />
        <span className="dock-account-label">{auth.user ? auth.user.display_name : 'Connect'}</span>
        {pendingCaptures > 0 && <span className="dock-badge">{pendingCaptures}</span>}
      </button>

      <div className="dock-right">
        <button
          type="button"
          className={[
            'dock-btn',
            focusMode && !isFocusOtherTab ? 'dock-focus-on' : '',
            activeDrawer === 'focus' ? 'dock-btn-active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => onToggleDrawer('focus')}
          title="Focus Mode"
        >
          <span
            className={
              focusMode && !isFocusOtherTab
                ? 'focus-dot'
                : focusMode
                  ? 'focus-dot focus-dot-muted'
                  : 'dock-icon'
            }
          >
            {!focusMode ? '⏱' : ''}
          </span>
          <span>{focusLabel}</span>
        </button>

        <button
          type="button"
          className={
            activeDrawer === 'settings'
              ? 'dock-btn dock-icon-only dock-btn-active'
              : 'dock-btn dock-icon-only'
          }
          onClick={() => onToggleDrawer('settings')}
          aria-label="Settings"
          title="Settings"
        >
          ⚙
        </button>
      </div>
    </footer>
  );
}
