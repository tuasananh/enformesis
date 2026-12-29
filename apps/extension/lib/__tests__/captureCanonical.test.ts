import type { LookupResponse, VocabEntry } from '@enformesis/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dispatchExtMessage } from '../../entrypoints/background';
import type { CaptureMessageResponse } from '../messages';
import { writeAuth } from '../storage';

const ENEMY_LOOKUP: LookupResponse = {
  cache_key: 'enemies',
  term: 'enemy',
  lemma: 'enemy',
  entries: [
    {
      pos: 'noun',
      ipa_uk: '/ˈen.ə.mi/',
      ipa_us: '/ˈen.ə.mi/',
      audio_uk_ref: 'dict:v1:en-gb:enemy',
      audio_us_ref: 'dict:v1:en-us:enemy',
      en_defs: ['Someone who is hostile to another.'],
      vi_defs: ['kẻ thù, kẻ địch'],
      examples: [],
    },
  ],
  collocations: [],
  ielts_synonyms: [],
  source_tier: 'dict_api',
  status: 'ok',
};

describe('Extension canonical base-form capture & exact-form opt-out', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
    await writeAuth({
      accessToken: 'acc-test',
      refreshToken: 'ref-test',
      user: { id: 'u-cap', email: 'learner@example.com', display_name: 'Learner' },
    });
  });

  it('normalizes inflected capture to base lemma while keeping inflected cloze_surface_form', async () => {
    let sentEntry: VocabEntry | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { entry: VocabEntry };
      sentEntry = parsed.entry;
      return new Response(
        JSON.stringify({ ok: true, kind: 'vocab', id: parsed.entry.id, headSeq: 1, idRemap: {} }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    const res = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'enemies',
      lookup: ENEMY_LOOKUP,
      contextSentence: 'They faced many enemies at the border.',
      sourceSite: 'example.com',
      sourceTitle: 'History Article',
      sourceUrl: 'https://example.com/history',
    })) as CaptureMessageResponse;

    expect(res).toMatchObject({ ok: true, synced: true, cardCount: 3 });
    expect(sentEntry).toMatchObject({
      term: 'enemy',
      lemma: 'enemy',
      audio_uk_ref: 'dict:v1:en-gb:enemy',
      audio_us_ref: 'dict:v1:en-us:enemy',
      cloze_surface_form: 'enemies',
    });
  });

  it('honors keepExactForm=true and regenerates audio refs to match the exact inflected word', async () => {
    let sentEntry: VocabEntry | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { entry: VocabEntry };
      sentEntry = parsed.entry;
      return new Response(
        JSON.stringify({ ok: true, kind: 'vocab', id: parsed.entry.id, headSeq: 2, idRemap: {} }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    const res = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'enemies',
      lookup: ENEMY_LOOKUP,
      keepExactForm: true,
      contextSentence: 'They faced many enemies at the border.',
      sourceSite: 'example.com',
      sourceTitle: 'History Article',
      sourceUrl: 'https://example.com/history',
    })) as CaptureMessageResponse;

    expect(res).toMatchObject({ ok: true, synced: true, cardCount: 3 });
    expect(sentEntry).toMatchObject({
      term: 'enemies',
      lemma: 'enemy',
      audio_uk_ref: 'dict:v1:en-gb:enemies',
      audio_us_ref: 'dict:v1:en-us:enemies',
      cloze_surface_form: 'enemies',
    });
  });

  it('preserves exact surface form when AI enrichment infers a different part of speech than the lemma', async () => {
    let sentEntry: VocabEntry | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { entry: VocabEntry };
      sentEntry = parsed.entry;
      return new Response(
        JSON.stringify({ ok: true, kind: 'vocab', id: parsed.entry.id, headSeq: 3, idRemap: {} }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    const strikeLookup: LookupResponse = {
      cache_key: 'striking',
      term: 'strike',
      lemma: 'strike',
      entries: [
        {
          pos: 'verb',
          ipa_uk: '/straɪk/',
          ipa_us: '/straɪk/',
          audio_uk_ref: 'dict:v1:en-gb:strike',
          audio_us_ref: 'dict:v1:en-us:strike',
          en_defs: ['Hit forcibly'],
          vi_defs: ['đánh'],
          examples: [],
        },
      ],
      collocations: [],
      ielts_synonyms: [],
      source_tier: 'dict_api',
      status: 'ok',
    };

    const res = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'striking',
      lookup: strikeLookup,
      aiInferredPos: 'adjective',
      enMeaning: 'attracting attention by reason of being unusual or noticeable',
      contextSentence: 'The cathedral has a striking facade.',
      sourceSite: 'example.com',
      sourceTitle: 'Architecture Notes',
      sourceUrl: 'https://example.com/arch',
    })) as CaptureMessageResponse;

    expect(res).toMatchObject({ ok: true, synced: true, cardCount: 3 });
    expect(sentEntry).toMatchObject({
      term: 'striking',
      lemma: 'strike',
      audio_uk_ref: 'dict:v1:en-gb:striking',
      audio_us_ref: 'dict:v1:en-us:striking',
      cloze_surface_form: 'striking',
    });
  });

  it('skips blank-only Cloze card generation when captured context is just a bare heading word', async () => {
    let sentEntry: VocabEntry | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { entry: VocabEntry };
      sentEntry = parsed.entry;
      return new Response(
        JSON.stringify({ ok: true, kind: 'vocab', id: parsed.entry.id, headSeq: 4, idRemap: {} }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    const res = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'Implementation',
      lookup: null,
      contextSentence: 'Implementation',
      sourceSite: 'codeforces.com',
      sourceTitle: 'Editorial',
      sourceUrl: 'https://codeforces.com/blog/entry/1',
    })) as CaptureMessageResponse;

    expect(res).toMatchObject({ ok: true, synced: true, cardCount: 2 });
    expect(sentEntry).toMatchObject({
      term: 'Implementation',
      context_sentence: 'Implementation',
      cloze_surface_form: null,
    });
  });
});
