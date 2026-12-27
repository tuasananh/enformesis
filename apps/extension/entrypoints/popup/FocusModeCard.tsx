import { useEffect, useState } from 'react';
import {
  MAX_FOCUS_DURATION_MINUTES,
  MIN_FOCUS_DURATION_MINUTES,
  type FocusModeState,
  type FocusScope,
} from '../../lib/focusMode';
import type { FocusModeActionResponse } from '../../lib/messages';

const FOCUS_PRESETS: ReadonlyArray<{ label: string; minutes: number | null }> = [
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
  { label: 'Until off', minutes: null },
];

function formatRemainingCountdown(endsAt: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.ceil((endsAt - nowMs) / 1000));
  const hours = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export interface FocusModeCardProps {
  focusMode: FocusModeState | null;
  currentTabId: number | null;
  defaultScope: FocusScope;
  doubleClickEnabled: boolean;
  onUpdate: (next: FocusModeState | null, savedScope?: FocusScope) => void;
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
}

export function FocusModeCard({
  focusMode,
  currentTabId,
  defaultScope,
  doubleClickEnabled,
  onUpdate,
  onStatus,
  onError,
}: FocusModeCardProps) {
  const [scopeOverride, setScopeOverride] = useState<FocusScope | null>(null);
  const [customMinutes, setCustomMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const selectedScope = scopeOverride ?? defaultScope;
  const effectiveScope: FocusScope =
    selectedScope === 'tab' && currentTabId === null ? 'all' : selectedScope;

  useEffect(() => {
    if (!focusMode || focusMode.endsAt === null) return;
    const endsAt = focusMode.endsAt;
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= endsAt) {
        window.clearInterval(id);
        void (
          chrome.runtime.sendMessage({ type: 'END_FOCUS_MODE' }) as Promise<FocusModeActionResponse>
        )
          .then((res) => {
            if (res?.ok) onUpdate(null);
          })
          .catch(() => {
            onUpdate(null);
          });
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [focusMode, onUpdate]);

  const handleStartFocus = async (durationMinutes: number | null) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    onStatus(null);
    try {
      const targetTabId = effectiveScope === 'tab' ? currentTabId : null;
      const res = (await chrome.runtime.sendMessage({
        type: 'START_FOCUS_MODE',
        scope: effectiveScope,
        tabId: targetTabId,
        durationMinutes,
      })) as FocusModeActionResponse;
      if (res?.ok) {
        setCustomMinutes('');
        setScopeOverride(null);
        if (res.focusMode) {
          setNowMs(res.focusMode.startedAt);
        }
        onUpdate(res.focusMode, effectiveScope);
      } else {
        onError(res?.error || 'Could not start Focus Mode.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not start Focus Mode.');
    } finally {
      setBusy(false);
    }
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(customMinutes.trim());
    if (
      !Number.isInteger(parsed) ||
      parsed < MIN_FOCUS_DURATION_MINUTES ||
      parsed > MAX_FOCUS_DURATION_MINUTES
    ) {
      onError(
        `Enter a whole number between ${MIN_FOCUS_DURATION_MINUTES} and ${MAX_FOCUS_DURATION_MINUTES} minutes.`,
      );
      return;
    }
    void handleStartFocus(parsed);
  };

  const handleExtend = async (addMinutes: number) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'EXTEND_FOCUS_MODE',
        addMinutes,
      })) as FocusModeActionResponse;
      if (res?.ok) {
        setNowMs(Date.now());
        onUpdate(res.focusMode);
      } else {
        onError(res?.error || 'Could not extend Focus Mode.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not extend Focus Mode.');
    } finally {
      setBusy(false);
    }
  };

  const handleExpandAllTabs = async () => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'EXPAND_FOCUS_TO_ALL_TABS',
      })) as FocusModeActionResponse;
      if (res?.ok) {
        onUpdate(res.focusMode);
      } else {
        onError(res?.error || 'Could not expand Focus Mode.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not expand Focus Mode.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnd = async () => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'END_FOCUS_MODE',
      })) as FocusModeActionResponse;
      if (res?.ok) {
        onUpdate(null);
      } else {
        onError(res?.error || 'Could not end Focus Mode.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not end Focus Mode.');
    } finally {
      setBusy(false);
    }
  };

  if (focusMode) {
    const isOtherTab = focusMode.scope === 'tab' && focusMode.tabId !== currentTabId;
    const countdown =
      focusMode.endsAt !== null
        ? `${formatRemainingCountdown(focusMode.endsAt, nowMs)} left`
        : 'Until turned off';

    if (isOtherTab) {
      return (
        <div className="box focus-card-other">
          <div className="focus-header">
            <div className="focus-title-row">
              <span className="focus-dot focus-dot-muted" />
              <span className="focus-title">Focus active on another tab</span>
            </div>
            <span className="focus-pill">{countdown}</span>
          </div>
          <div className="sub">Lookups still work on this tab.</div>
          <div className="row">
            <button
              type="button"
              disabled={busy}
              className="btn btn-sec focus-flex-btn"
              onClick={() => void handleExpandAllTabs()}
            >
              Expand to All tabs
            </button>
            <button
              type="button"
              disabled={busy}
              className="btn btn-sec"
              onClick={() => void handleEnd()}
            >
              End Focus
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="box focus-card-active">
        <div className="focus-header">
          <div className="focus-title-row">
            <span className="focus-dot" />
            <span className="focus-title">Focus Mode ON</span>
          </div>
          <span className="focus-pill focus-pill-active">
            {focusMode.scope === 'all' ? 'All tabs' : 'This tab'}
          </span>
        </div>
        <div className="focus-timer">
          {focusMode.endsAt !== null
            ? `${formatRemainingCountdown(focusMode.endsAt, nowMs)} left`
            : 'Active until turned off'}
        </div>
        <div className="sub">Double-click lookups are paused.</div>
        <div className="row">
          {focusMode.endsAt !== null && (
            <button
              type="button"
              disabled={busy}
              className="btn btn-sec"
              onClick={() => void handleExtend(15)}
            >
              +15m
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            className="btn btn-primary focus-flex-btn"
            onClick={() => void handleEnd()}
          >
            End Focus
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="box">
      <div className="focus-header">
        <span className="focus-title">Focus Mode</span>
        <div className="segmented" role="group" aria-label="Focus Mode scope">
          <button
            type="button"
            className={effectiveScope === 'all' ? 'seg-btn seg-btn-active' : 'seg-btn'}
            disabled={busy}
            onClick={() => setScopeOverride('all')}
          >
            All tabs
          </button>
          <button
            type="button"
            className={effectiveScope === 'tab' ? 'seg-btn seg-btn-active' : 'seg-btn'}
            disabled={busy || currentTabId === null}
            title={currentTabId === null ? 'No active webpage tab detected' : undefined}
            onClick={() => setScopeOverride('tab')}
          >
            This tab
          </button>
        </div>
      </div>
      <div className="sub">Pause double-click lookups during tests or reading.</div>
      <div className="focus-presets">
        {FOCUS_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            disabled={busy}
            className="btn btn-sec focus-preset-btn"
            onClick={() => void handleStartFocus(preset.minutes)}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <form className="row" onSubmit={handleCustomSubmit}>
        <input
          type="number"
          min={MIN_FOCUS_DURATION_MINUTES}
          max={MAX_FOCUS_DURATION_MINUTES}
          step={1}
          inputMode="numeric"
          className="input"
          value={customMinutes}
          onChange={(e) => setCustomMinutes(e.target.value)}
          placeholder="Custom min (1–480)"
        />
        <button type="submit" disabled={busy || !customMinutes.trim()} className="btn btn-sec">
          Start
        </button>
      </form>
      {!doubleClickEnabled && (
        <div className="sub">Double-click lookup is currently turned off in Settings.</div>
      )}
    </div>
  );
}
