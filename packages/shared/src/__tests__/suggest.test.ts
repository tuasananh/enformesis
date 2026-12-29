import { describe, expect, it } from 'vitest';
import {
  computePrefixUpperBound,
  normalizeSuggestQuery,
  splitPrefixHighlight,
  SuggestResponseSchema,
} from '../index.js';

describe('typeahead suggest helpers & schemas', () => {
  it('normalizes whitespace, casing, and length on suggest queries', () => {
    expect(normalizeSuggestQuery('  ExAcEr   Bate  ')).toBe('exacer bate');
    expect(normalizeSuggestQuery('a'.repeat(100)).length).toBe(60);
    expect(normalizeSuggestQuery('   ')).toBe('');
  });

  it('computes strict binary upper bounds for B-tree prefix range scans', () => {
    expect(computePrefixUpperBound('exac')).toBe('exad');
    expect(computePrefixUpperBound('abz')).toBe('ab{');
    expect(computePrefixUpperBound('')).toBeNull();
    expect(computePrefixUpperBound('\uffff\uffff')).toBeNull();

    const prefix = 'mit';
    const upper = computePrefixUpperBound(prefix);
    expect(upper).toBe('miu');
    expect('mitigate' >= prefix && 'mitigate' < (upper ?? '')).toBe(true);
    expect('mit' >= prefix && 'mit' < (upper ?? '')).toBe(true);
    expect('mix' >= prefix && 'mix' < (upper ?? '')).toBe(false);
    expect('mi' >= prefix && 'mi' < (upper ?? '')).toBe(false);
  });

  it('splits matched prefixes while preserving display casing', () => {
    expect(splitPrefixHighlight('Exacerbate', 'exac')).toEqual({
      match: 'Exac',
      rest: 'erbate',
    });
    expect(splitPrefixHighlight('mitigate', '  MIT ')).toEqual({
      match: 'mit',
      rest: 'igate',
    });
    expect(splitPrefixHighlight('viable', 'xyz')).toEqual({
      match: '',
      rest: 'viable',
    });
  });

  it('validates SuggestResponse payloads via Zod', () => {
    const parsed = SuggestResponseSchema.parse({
      query: 'ex',
      suggestions: [
        {
          term: 'exacerbate',
          pos: 'verb',
          ipa: '/ɪɡˈzæs.ə.beɪt/',
          vi_preview: 'làm trầm trọng thêm',
        },
      ],
    });
    expect(parsed.suggestions).toHaveLength(1);
    expect(parsed.suggestions[0]?.term).toBe('exacerbate');
  });
});
