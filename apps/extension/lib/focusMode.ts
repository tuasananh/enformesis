export type FocusScope = 'all' | 'tab';

export interface FocusModeState {
  scope: FocusScope;
  /** Target tab ID when scope === 'tab'; null when scope === 'all'. */
  tabId: number | null;
  startedAt: number;
  /** Epoch ms when Focus Mode expires, or null for indefinite ('Until off'). */
  endsAt: number | null;
}

export const FOCUS_MODE_STORAGE_KEY = 'enformesis_focus_mode';
export const FOCUS_END_ALARM_NAME = 'enformesis-focus-end';
export const FOCUS_TICK_ALARM_NAME = 'enformesis-focus-tick';
export const MIN_FOCUS_DURATION_MINUTES = 1;
export const MAX_FOCUS_DURATION_MINUTES = 480;

const FOCUS_BADGE_BG = '#3730A3';
const FOCUS_BADGE_TEXT = '#FAF9F5';

function normalizeFocusModeState(raw: unknown): FocusModeState | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<FocusModeState>;
  if (rec.scope !== 'all' && rec.scope !== 'tab') return null;
  if (typeof rec.startedAt !== 'number' || !Number.isFinite(rec.startedAt)) return null;
  if (rec.endsAt !== null && (typeof rec.endsAt !== 'number' || !Number.isFinite(rec.endsAt))) {
    return null;
  }
  const tabId =
    typeof rec.tabId === 'number' && Number.isInteger(rec.tabId) && rec.tabId >= 0
      ? rec.tabId
      : null;
  if (rec.scope === 'tab' && tabId === null) return null;

  return {
    scope: rec.scope,
    tabId: rec.scope === 'tab' ? tabId : null,
    startedAt: rec.startedAt,
    endsAt: rec.endsAt ?? null,
  };
}

async function readRawFocusMode(): Promise<FocusModeState | null> {
  const res = await chrome.storage.local.get(FOCUS_MODE_STORAGE_KEY);
  return normalizeFocusModeState(res[FOCUS_MODE_STORAGE_KEY]);
}

function isFocusModeExpired(state: FocusModeState, now = Date.now()): boolean {
  return state.endsAt !== null && state.endsAt <= now;
}

export function isFocusActiveForTab(
  state: FocusModeState | null,
  tabId: number | null | undefined,
  now = Date.now(),
): boolean {
  if (!state || isFocusModeExpired(state, now)) return false;
  if (state.scope === 'all') return true;
  return typeof tabId === 'number' && state.tabId === tabId;
}

/**
 * Compact 2-3 char label for the Chrome toolbar icon badge:
 * - Indefinite: "ON"
 * - < 1 min: "<1m"
 * - 1..99 min: "45m"
 * - >= 100 min: "2h", "3h", ...
 */
export function formatFocusBadgeText(state: FocusModeState, now = Date.now()): string {
  if (state.endsAt === null) return 'ON';
  const remainingMs = state.endsAt - now;
  if (remainingMs <= 0) return '';
  if (remainingMs < 60_000) return '<1m';
  const totalMin = Math.ceil(remainingMs / 60_000);
  if (totalMin <= 99) return `${totalMin}m`;
  return `${Math.ceil(totalMin / 60)}h`;
}

async function safeChromeCall(fn: () => Promise<unknown> | void): Promise<void> {
  try {
    await fn();
  } catch {
    // Tab may already be closed or action API may be partially mocked in tests.
  }
}

async function clearFocusAlarms(): Promise<void> {
  if (!chrome.alarms) return;
  await Promise.all([
    safeChromeCall(() => chrome.alarms.clear(FOCUS_END_ALARM_NAME)),
    safeChromeCall(() => chrome.alarms.clear(FOCUS_TICK_ALARM_NAME)),
  ]);
}

async function scheduleFocusAlarms(state: FocusModeState, now = Date.now()): Promise<void> {
  await clearFocusAlarms();
  if (!chrome.alarms || state.endsAt === null) return;
  const when = Math.max(now + 1_000, state.endsAt);
  await safeChromeCall(() => chrome.alarms.create(FOCUS_END_ALARM_NAME, { when }));
  if (state.endsAt - now > 60_000) {
    await safeChromeCall(() =>
      chrome.alarms.create(FOCUS_TICK_ALARM_NAME, {
        delayInMinutes: 1,
        periodInMinutes: 1,
      }),
    );
  }
}

async function clearTabBadgeOverride(tabId: number): Promise<void> {
  if (!chrome.action?.setBadgeText) return;
  const details: { tabId: number; text?: string } = { tabId };
  await safeChromeCall(() => chrome.action.setBadgeText(details as chrome.action.BadgeTextDetails));
}

async function applyFocusBadge(
  state: FocusModeState | null,
  previousTabId: number | null,
  now = Date.now(),
): Promise<void> {
  if (!chrome.action?.setBadgeText) return;

  // Clear previous per-tab override when switching scopes, tabs, or turning off.
  if (previousTabId !== null && (state?.scope !== 'tab' || state.tabId !== previousTabId)) {
    await clearTabBadgeOverride(previousTabId);
  }

  if (!state || isFocusModeExpired(state, now)) {
    await safeChromeCall(() => chrome.action.setBadgeText({ text: '' }));
    return;
  }

  const text = formatFocusBadgeText(state, now);
  if (state.scope === 'tab' && state.tabId !== null) {
    const tabId = state.tabId;
    await safeChromeCall(() => chrome.action.setBadgeText({ text: '' }));
    await safeChromeCall(() =>
      chrome.action.setBadgeBackgroundColor({ color: FOCUS_BADGE_BG, tabId }),
    );
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      await safeChromeCall(() =>
        chrome.action.setBadgeTextColor({ color: FOCUS_BADGE_TEXT, tabId }),
      );
    }
    await safeChromeCall(() => chrome.action.setBadgeText({ text, tabId }));
  } else {
    await safeChromeCall(() => chrome.action.setBadgeBackgroundColor({ color: FOCUS_BADGE_BG }));
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      await safeChromeCall(() => chrome.action.setBadgeTextColor({ color: FOCUS_BADGE_TEXT }));
    }
    await safeChromeCall(() => chrome.action.setBadgeText({ text }));
  }
}

async function tabExists(tabId: number): Promise<boolean> {
  if (!chrome.tabs?.get) return true;
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

export async function endFocusMode(): Promise<void> {
  const prev = await readRawFocusMode();
  await chrome.storage.local.remove(FOCUS_MODE_STORAGE_KEY);
  await clearFocusAlarms();
  await applyFocusBadge(null, prev?.tabId ?? null);
}

export async function syncFocusModeState(now = Date.now()): Promise<FocusModeState | null> {
  const state = await readRawFocusMode();
  if (!state) {
    await clearFocusAlarms();
    await applyFocusBadge(null, null, now);
    return null;
  }

  if (isFocusModeExpired(state, now)) {
    await endFocusMode();
    return null;
  }

  if (state.scope === 'tab' && state.tabId !== null && !(await tabExists(state.tabId))) {
    await endFocusMode();
    return null;
  }

  await applyFocusBadge(state, null, now);
  if (state.endsAt !== null) {
    await scheduleFocusAlarms(state, now);
  }
  return state;
}

export async function getActiveFocusMode(now = Date.now()): Promise<FocusModeState | null> {
  const state = await readRawFocusMode();
  if (!state) return null;
  if (isFocusModeExpired(state, now)) {
    await endFocusMode();
    return null;
  }
  return state;
}

export interface StartFocusModeInput {
  scope: FocusScope;
  tabId: number | null;
  durationMinutes: number | null;
  now?: number;
}

export async function startFocusMode(
  input: StartFocusModeInput,
): Promise<{ ok: true; focusMode: FocusModeState } | { ok: false; error: string }> {
  const now = input.now ?? Date.now();
  const prev = await readRawFocusMode();

  if (
    input.scope === 'tab' &&
    (typeof input.tabId !== 'number' || !Number.isInteger(input.tabId))
  ) {
    return { ok: false, error: 'Cannot focus this tab — try All tabs instead.' };
  }

  let endsAt: number | null = null;
  if (input.durationMinutes !== null) {
    const mins = Math.round(input.durationMinutes);
    if (
      !Number.isFinite(input.durationMinutes) ||
      mins < MIN_FOCUS_DURATION_MINUTES ||
      mins > MAX_FOCUS_DURATION_MINUTES
    ) {
      return {
        ok: false,
        error: `Duration must be between ${MIN_FOCUS_DURATION_MINUTES} and ${MAX_FOCUS_DURATION_MINUTES} minutes.`,
      };
    }
    endsAt = now + mins * 60_000;
  }

  const next: FocusModeState = {
    scope: input.scope,
    tabId: input.scope === 'tab' ? input.tabId : null,
    startedAt: now,
    endsAt,
  };

  await chrome.storage.local.set({ [FOCUS_MODE_STORAGE_KEY]: next });
  await scheduleFocusAlarms(next, now);
  await applyFocusBadge(next, prev?.tabId ?? null, now);
  return { ok: true, focusMode: next };
}

export async function extendFocusMode(
  addMinutes: number,
  now = Date.now(),
): Promise<{ ok: true; focusMode: FocusModeState } | { ok: false; error: string }> {
  const current = await getActiveFocusMode(now);
  if (!current) {
    return { ok: false, error: 'Focus Mode is not active.' };
  }
  if (current.endsAt === null) {
    return { ok: true, focusMode: current };
  }
  const mins = Math.round(addMinutes);
  if (!Number.isFinite(addMinutes) || mins < 1) {
    return { ok: false, error: 'Extension must be at least 1 minute.' };
  }

  const maxEndsAt = now + MAX_FOCUS_DURATION_MINUTES * 60_000;
  const nextEndsAt = Math.min(Math.max(current.endsAt, now) + mins * 60_000, maxEndsAt);
  const next: FocusModeState = {
    ...current,
    endsAt: Math.max(current.endsAt, nextEndsAt),
  };

  await chrome.storage.local.set({ [FOCUS_MODE_STORAGE_KEY]: next });
  await scheduleFocusAlarms(next, now);
  await applyFocusBadge(next, null, now);
  return { ok: true, focusMode: next };
}

export async function expandFocusModeToAllTabs(
  now = Date.now(),
): Promise<{ ok: true; focusMode: FocusModeState } | { ok: false; error: string }> {
  const current = await getActiveFocusMode(now);
  if (!current) {
    return { ok: false, error: 'Focus Mode is not active.' };
  }
  if (current.scope === 'all') {
    return { ok: true, focusMode: current };
  }

  const prevTabId = current.tabId;
  const next: FocusModeState = {
    ...current,
    scope: 'all',
    tabId: null,
  };

  await chrome.storage.local.set({ [FOCUS_MODE_STORAGE_KEY]: next });
  await applyFocusBadge(next, prevTabId, now);
  return { ok: true, focusMode: next };
}

export async function handleFocusedTabRemoved(tabId: number): Promise<void> {
  const current = await readRawFocusMode();
  if (current && current.scope === 'tab' && current.tabId === tabId) {
    await endFocusMode();
  }
}

export async function handleFocusedTabUpdated(tabId: number, now = Date.now()): Promise<void> {
  const current = await getActiveFocusMode(now);
  if (current && current.scope === 'tab' && current.tabId === tabId) {
    await applyFocusBadge(current, null, now);
  }
}

export async function isCurrentTabFocusActive(): Promise<boolean> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'CHECK_FOCUS_MODE' })) as
      { active?: boolean } | undefined;
    return Boolean(res?.active);
  } catch {
    return false;
  }
}
