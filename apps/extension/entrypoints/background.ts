import type { EnrichResponse, LookupResponse, SuggestResponse } from '@enformesis/shared';
import { apiFetchAuthed } from '../lib/apiClient';
import { handleCaptureVocab } from '../lib/captureHandlers';
import { FLUSH_ALARM_NAME, flushLocalFallbackCaptures } from '../lib/captureQueue';
import {
  endFocusMode,
  expandFocusModeToAllTabs,
  extendFocusMode,
  FOCUS_END_ALARM_NAME,
  FOCUS_TICK_ALARM_NAME,
  getActiveFocusMode,
  handleFocusedTabRemoved,
  handleFocusedTabUpdated,
  isFocusActiveForTab,
  startFocusMode,
  syncFocusModeState,
} from '../lib/focusMode';
import type {
  AudioMessageResponse,
  CheckFocusModeResponse,
  ContentScriptAck,
  ContentScriptMessage,
  EnrichMessageResponse,
  ExtMessage,
  FlushCapturesResponse,
  FocusModeActionResponse,
  LookupMessageResponse,
  PairExchangeResponse,
  SuggestMessageResponse,
} from '../lib/messages';
import {
  clearAuth,
  countLocalFallbackCaptures,
  readAuth,
  readSettings,
  removeLocalFallbackCapturesForUser,
  writeAuth,
  writePendingContextLookup,
  writeSettings,
} from '../lib/storage';

const PRIVILEGED_MESSAGE_TYPES = new Set<ExtMessage['type']>([
  'GET_STATUS',
  'PAIR_EXCHANGE',
  'FLUSH_PENDING_CAPTURES',
  'DISCONNECT',
  'START_FOCUS_MODE',
  'EXTEND_FOCUS_MODE',
  'EXPAND_FOCUS_TO_ALL_TABS',
  'END_FOCUS_MODE',
]);

export const CONTEXT_MENU_LOOKUP_ID = 'enformesis-lookup-selection';
const SW_FETCH_TIMEOUT_MS = 12_000;

function safeSourceSiteFromUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return 'pdf';
  try {
    const hostname = new URL(rawUrl).hostname.replace(/^www\./, '').trim();
    return hostname ? hostname.slice(0, 64) : 'pdf';
  } catch {
    return 'pdf';
  }
}

export async function handleContextMenuLookup(
  selectionText: string | undefined,
  tab?: { id?: number; windowId?: number; url?: string; title?: string },
  frameId?: number,
): Promise<'popover' | 'popup' | 'window' | 'ignored'> {
  const term = (selectionText ?? '').trim().replace(/\s+/g, ' ');
  if (!term || term.length > 120) return 'ignored';

  // Prefer the in-page floating lookup popover when the content script is active.
  if (typeof tab?.id === 'number' && typeof chrome.tabs?.sendMessage === 'function') {
    try {
      const msg: ContentScriptMessage = { type: 'OPEN_CONTEXT_LOOKUP', term };
      const res = (
        typeof frameId === 'number'
          ? await chrome.tabs.sendMessage(tab.id, msg, { frameId })
          : await chrome.tabs.sendMessage(tab.id, msg)
      ) as ContentScriptAck | undefined;
      if (res?.ok) return 'popover';
    } catch {
      // Content script cannot run on PDFs, chrome:// pages, Chrome Web Store, etc.
    }
  }

  // Fallback for PDFs & restricted pages: open the Spotlight popup pre-filled with the term.
  // Kick off storage write concurrently with openPopup so the transient user gesture is less
  // likely to expire while Popup subscribes to storage.onChanged as well.
  const writePromise = writePendingContextLookup({
    term,
    sourceSite: safeSourceSiteFromUrl(tab?.url),
    sourceTitle: tab?.title || 'Chrome PDF / Web',
    sourceUrl: tab?.url || '',
    createdAt: Date.now(),
  });

  if (typeof chrome.action?.openPopup === 'function') {
    try {
      const openPromise =
        typeof tab?.windowId === 'number'
          ? chrome.action.openPopup({ windowId: tab.windowId })
          : chrome.action.openPopup();
      await Promise.all([writePromise, openPromise]);
      return 'popup';
    } catch {
      await writePromise;
      // Older Chromium or unavailable action popup — fall through to standalone popup window.
    }
  } else {
    await writePromise;
  }

  if (typeof chrome.windows?.create === 'function') {
    const popupUrl = chrome.runtime?.getURL ? chrome.runtime.getURL('popup.html') : 'popup.html';
    await chrome.windows.create({
      url: popupUrl,
      type: 'popup',
      width: 404,
      height: 610,
      focused: true,
    });
    return 'window';
  }

  return 'ignored';
}

export interface MessageSenderInfo {
  id?: string;
  tab?: { id?: number } | undefined;
  url?: string;
}

export function isAuthorizedMessageSender(
  message: ExtMessage,
  sender: MessageSenderInfo | undefined,
): boolean {
  if (!sender) return false;
  const runtimeId = chrome.runtime?.id;
  if (runtimeId && sender.id && sender.id !== runtimeId) {
    return false;
  }
  if (!PRIVILEGED_MESSAGE_TYPES.has(message.type)) {
    return true;
  }
  // Privileged auth/status actions are strictly restricted to extension UI pages (popup/options),
  // never content scripts running inside arbitrary webpages.
  if (sender.tab) return false;
  const extPrefix = chrome.runtime?.getURL ? chrome.runtime.getURL('') : '';
  if (extPrefix && sender.url && !sender.url.startsWith(extPrefix)) {
    return false;
  }
  return true;
}

async function handleLookup(term: string): Promise<LookupMessageResponse> {
  try {
    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    const res = await fetch(`${base}/api/lookup?term=${encodeURIComponent(term.trim())}`, {
      signal: AbortSignal.timeout(SW_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as LookupResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

async function handleSuggest(query: string, limit = 8): Promise<SuggestMessageResponse> {
  try {
    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    const url = `${base}/api/lookup/suggest?q=${encodeURIComponent(query.trim())}&limit=${limit}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(SW_FETCH_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as SuggestResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function handleFetchAudio(term: string, accent: 'uk' | 'us'): Promise<AudioMessageResponse> {
  try {
    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    const res = await fetch(
      `${base}/api/audio/tts?text=${encodeURIComponent(term.trim())}&accent=${accent}`,
      { mode: 'cors', signal: AbortSignal.timeout(SW_FETCH_TIMEOUT_MS) },
    );
    if (!res.ok) return { ok: false, error: `Audio HTTP ${res.status}` };
    const contentType =
      (res.headers.get('content-type') || 'audio/mpeg').split(';')[0]?.trim() || 'audio/mpeg';
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength === 0) return { ok: false, error: 'Empty audio response' };
    return { ok: true, base64: arrayBufferToBase64(bytes), contentType };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Audio network error' };
  }
}

async function handleEnrich(term: string, contextSentence: string): Promise<EnrichMessageResponse> {
  try {
    const res = await apiFetchAuthed('/api/lookup/enrich', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ term, context_sentence: contextSentence }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      return { ok: false, error: body.message || body.error || `HTTP ${res.status}` };
    }
    const data = (await res.json()) as EnrichResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

async function handlePairExchange(pairCode: string): Promise<PairExchangeResponse> {
  try {
    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    const res = await fetch(`${base}/api/auth/pair/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pair_code: pairCode, device_label: 'Desktop Chromium Extension' }),
      signal: AbortSignal.timeout(SW_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: err.error || `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      access_token: string;
      refresh_token: string;
      user: { id: string; email: string; display_name: string };
    };
    await writeAuth({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      user: data.user,
    });
    const flushed = await flushLocalFallbackCaptures(apiFetchAuthed);
    return { ok: true, user: data.user, flushedCount: flushed.flushed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function dispatchExtMessage(
  message: ExtMessage,
  sender?: MessageSenderInfo,
): Promise<unknown> {
  switch (message.type) {
    case 'LOOKUP_TERM':
      return handleLookup(message.term);
    case 'SUGGEST_TERMS':
      return handleSuggest(message.query, message.limit);
    case 'FETCH_AUDIO':
      return handleFetchAudio(message.term, message.accent);
    case 'ENRICH_TERM':
      return handleEnrich(message.term, message.contextSentence);
    case 'CAPTURE_VOCAB':
      return handleCaptureVocab(message);
    case 'PAIR_EXCHANGE':
      return handlePairExchange(message.pairCode);
    case 'FLUSH_PENDING_CAPTURES': {
      const res = await flushLocalFallbackCaptures(apiFetchAuthed);
      return { ok: true, ...res } satisfies FlushCapturesResponse;
    }
    case 'GET_STATUS': {
      const [auth, pendingCaptures, settings, focusMode] = await Promise.all([
        readAuth(),
        countLocalFallbackCaptures(),
        readSettings(),
        syncFocusModeState(),
      ]);
      if (auth.accessToken && pendingCaptures > 0) {
        void flushLocalFallbackCaptures(apiFetchAuthed);
      }
      return {
        auth,
        settings,
        pendingCaptures,
        focusMode,
      };
    }
    case 'CHECK_FOCUS_MODE': {
      const state = await getActiveFocusMode();
      return {
        active: isFocusActiveForTab(state, sender?.tab?.id),
      } satisfies CheckFocusModeResponse;
    }
    case 'START_FOCUS_MODE': {
      const res = await startFocusMode({
        scope: message.scope,
        tabId: message.tabId,
        durationMinutes: message.durationMinutes,
      });
      if (res.ok) {
        await writeSettings({ defaultFocusScope: message.scope });
      }
      return res satisfies FocusModeActionResponse;
    }
    case 'EXTEND_FOCUS_MODE': {
      const res = await extendFocusMode(message.addMinutes);
      return res satisfies FocusModeActionResponse;
    }
    case 'EXPAND_FOCUS_TO_ALL_TABS': {
      const res = await expandFocusModeToAllTabs();
      return res satisfies FocusModeActionResponse;
    }
    case 'END_FOCUS_MODE': {
      await endFocusMode();
      return { ok: true, focusMode: null } satisfies FocusModeActionResponse;
    }
    case 'DISCONNECT': {
      const current = await readAuth();
      if (current.accessToken) {
        await apiFetchAuthed('/api/auth/logout', {
          method: 'POST',
          signal: AbortSignal.timeout(4_000),
        }).catch(() => {});
      }
      await clearAuth();
      if (current.user?.id) {
        await removeLocalFallbackCapturesForUser(current.user.id);
      }
      return { ok: true };
    }
  }
}

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_LOOKUP_ID,
        title: 'Look up "%s"',
        contexts: ['selection'],
      });
    });
    void flushLocalFallbackCaptures(apiFetchAuthed);
    void syncFocusModeState();
  });

  chrome.runtime.onStartup?.addListener(() => {
    void flushLocalFallbackCaptures(apiFetchAuthed);
    void syncFocusModeState();
  });

  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === FLUSH_ALARM_NAME) {
      void flushLocalFallbackCaptures(apiFetchAuthed);
    } else if (alarm.name === FOCUS_END_ALARM_NAME || alarm.name === FOCUS_TICK_ALARM_NAME) {
      void syncFocusModeState();
    }
  });

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    void handleFocusedTabRemoved(tabId);
  });

  chrome.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') {
      void handleFocusedTabUpdated(tabId);
    }
  });

  if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
    self.addEventListener('online', () => {
      void flushLocalFallbackCaptures(apiFetchAuthed);
    });
  }

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_LOOKUP_ID || !info.selectionText) return;
    void handleContextMenuLookup(info.selectionText, tab, info.frameId);
  });

  chrome.runtime.onMessage.addListener((message: ExtMessage, sender, sendResponse) => {
    if (!isAuthorizedMessageSender(message, sender)) {
      if (typeof sendResponse === 'function') {
        sendResponse({ ok: false, error: 'unauthorized_sender' });
      }
      return false;
    }

    void dispatchExtMessage(message, sender)
      .then((res) => {
        if (typeof sendResponse === 'function') {
          sendResponse(res);
        }
      })
      .catch((err) => {
        if (typeof sendResponse === 'function') {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'unexpected_extension_error',
          });
        }
      });
    return true;
  });
});
