import { describe, expect, it } from 'vitest';
import {
  buildFtsPrefixQuery,
  computePrefixUpperBound,
  foldVietnameseDiacritics,
  hasVietnameseDiacritics,
  normalizeSuggestQuery,
  splitPrefixHighlight,
  splitVietnameseHighlight,
  SuggestResponseSchema,
} from '../index.js';

describe('typeahead suggest helpers & schemas', () => {
  it('normalizes whitespace, casing, and length on suggest queries', () => {
    expect(normalizeSuggestQuery('  ExAcEr   Bate  ')).toBe('exacer bate');
    expect(normalizeSuggestQuery('a'.repeat(100)).length).toBe(60);
    expect(normalizeSuggestQuery('   ')).toBe('');
  });

  it('folds Vietnamese diacritics including đ/Đ and detects diacritic queries', () => {
    expect(foldVietnameseDiacritics('Động lực, làm trầm trọng thêm')).toBe(
      'dong luc, lam tram trong them',
    );
    expect(foldVietnameseDiacritics('Bền vững — chỗ ở')).toBe('ben vung — cho o');
    expect(hasVietnameseDiacritics('bền vững')).toBe(true);
    expect(hasVietnameseDiacritics('động lực')).toBe(true);
    expect(hasVietnameseDiacritics('ben vung')).toBe(false);
    expect(hasVietnameseDiacritics('exacerbate')).toBe(false);
  });

  it('builds injection-safe FTS5 prefix queries', () => {
    expect(buildFtsPrefixQuery('làm trầm trọng')).toBe('"lam"* "tram"* "trong"*');
    expect(buildFtsPrefixQuery('động lực" OR 1=1;')).toBe('"dong"* "luc"* "or"* "1"* "1"*');
    expect(buildFtsPrefixQuery('a')).toBeNull();
    expect(buildFtsPrefixQuery('   ')).toBeNull();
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

  it('highlights Vietnamese tokens diacritic-insensitively while preserving original text', () => {
    const segs = splitVietnameseHighlight('làm trầm trọng thêm', 'lam tram');
    expect(segs.filter((s) => s.highlight).map((s) => s.text)).toEqual(['làm', 'trầm']);
    expect(segs.map((s) => s.text).join('')).toBe('làm trầm trọng thêm');

    const dongLuc = splitVietnameseHighlight('động lực, sự khuyến khích', 'dong luc');
    expect(dongLuc.filter((s) => s.highlight).map((s) => s.text)).toEqual(['động', 'lực']);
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
          match_type: 'vi_meaning',
        },
      ],
    });
    expect(parsed.suggestions).toHaveLength(1);
    expect(parsed.suggestions[0]?.match_type).toBe('vi_meaning');
  });
});
