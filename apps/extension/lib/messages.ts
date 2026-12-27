import type { EnrichResponse, LookupResponse, QuestionType, Skill } from '@enformesis/shared';
import type { FocusModeState, FocusScope } from './focusMode';
import type { ExtensionAuthState, ExtensionSettings } from './storage';

export type ExtMessage =
  | { type: 'LOOKUP_TERM'; term: string }
  | { type: 'FETCH_AUDIO'; term: string; accent: 'uk' | 'us' }
  | { type: 'ENRICH_TERM'; term: string; contextSentence: string }
  | {
      type: 'CAPTURE_VOCAB';
      term: string;
      lookup?: LookupResponse | null;
      enMeaning?: string;
      viMeaning?: string;
      collocations?: string[];
      contextSentence: string;
      sourceSite: string;
      sourceTitle: string;
      sourceUrl: string;
      mediaTimestampSec?: number | null;
      tags?: string[];
    }
  | {
      type: 'CAPTURE_PARAPHRASE';
      passagePhrase: string;
      questionPhrase: string;
      passageContext: string;
      questionContext: string;
      skill?: 'listening' | 'reading';
      sourceSite: string;
      sourceTitle: string;
      sourceUrl: string;
      note?: string | null;
    }
  | {
      type: 'CAPTURE_MISTAKE';
      skill: Skill;
      questionType: QuestionType;
      questionRef?: string | null;
      promptSnippet: string;
      userAnswer?: string | null;
      correctAnswer: string;
      trapNote?: string | null;
      sourceSite: string;
      sourceTitle: string;
      sourceUrl: string;
      alsoCreateVocabCard?: boolean;
    }
  | { type: 'PAIR_EXCHANGE'; pairCode: string }
  | { type: 'FLUSH_PENDING_CAPTURES' }
  | { type: 'GET_STATUS' }
  | { type: 'DISCONNECT' }
  | { type: 'CHECK_FOCUS_MODE' }
  | {
      type: 'START_FOCUS_MODE';
      scope: FocusScope;
      tabId: number | null;
      durationMinutes: number | null;
    }
  | { type: 'EXTEND_FOCUS_MODE'; addMinutes: number }
  | { type: 'EXPAND_FOCUS_TO_ALL_TABS' }
  | { type: 'END_FOCUS_MODE' };

export interface StatusResponse {
  auth: ExtensionAuthState;
  settings: ExtensionSettings;
  pendingCaptures: number;
  focusMode: FocusModeState | null;
}

export interface CheckFocusModeResponse {
  active: boolean;
}

export type FocusModeActionResponse =
  { ok: true; focusMode: FocusModeState | null } | { ok: false; error: string };

export type PairExchangeResponse =
  | {
      ok: true;
      user: { id: string; email: string; display_name: string };
      flushedCount: number;
    }
  | { ok: false; error: string };

export interface FlushCapturesResponse {
  ok: true;
  flushed: number;
  remaining: number;
}

export type LookupMessageResponse =
  { ok: true; data: LookupResponse } | { ok: false; error: string };

export type AudioMessageResponse =
  { ok: true; base64: string; contentType: string } | { ok: false; error: string };

export type EnrichMessageResponse =
  { ok: true; data: EnrichResponse } | { ok: false; error: string };

export type CaptureMessageResponse =
  { ok: true; synced: boolean; cardCount: number; message: string } | { ok: false; error: string };
