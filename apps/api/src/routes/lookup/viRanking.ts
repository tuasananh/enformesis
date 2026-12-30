import { foldVietnameseDiacritics, hasVietnameseDiacritics } from '@enformesis/shared';
import type { EnViSense } from './providers.js';

export function truncatePreview(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  return clean.length > 100 ? `${clean.slice(0, 99).trimEnd()}…` : clean;
}

function normalizeViClause(clause: string, stripParens = false): string {
  const base = stripParens ? clause.replace(/\([^)]*\)/g, ' ') : clause;
  return foldVietnameseDiacritics(base)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeViWithDiacritics(clause: string): string {
  return clause
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ViPreviewScore {
  pos: string | null;
  viPreview: string;
  /** Higher is better: combines exact/phrase gloss quality + diacritic match + headword frequency + bm25 */
  compositeScore: number;
}

/**
 * Computes a composite VI->EN ranking score so high-frequency everyday words
 * (e.g., "common", "popular", "widespread" for "pho bien") outrank obscure
 * monosemous entries (e.g., "catholic", "simpliciter") that happen to list
 * the query as a standalone secondary clause.
 */
export function scoreVietnameseCandidate(
  senses: EnViSense[],
  rawQuery: string,
  foldedQuery: string,
  freqRank: number | null,
  ftsRank: number | null,
): ViPreviewScore {
  const cleanFoldedQuery = normalizeViClause(foldedQuery);
  const queryHasDiacritics = hasVietnameseDiacritics(rawQuery);
  const cleanRawQuery = queryHasDiacritics ? normalizeViWithDiacritics(rawQuery) : '';
  const tokens = cleanFoldedQuery.split(' ').filter(Boolean);

  let bestMatchPoints = 0;
  let bestPos: string | null = senses[0]?.pos ? senses[0].pos.slice(0, 32) : null;
  let bestPreview = truncatePreview(senses[0]?.vi[0] ?? '');

  for (let sIdx = 0; sIdx < senses.length; sIdx++) {
    const sense = senses[sIdx];
    if (!sense) continue;
    for (let vIdx = 0; vIdx < sense.vi.length; vIdx++) {
      const vi = sense.vi[vIdx] ?? '';
      const clauses = vi.split(/[,;]/);
      let points = 0;

      for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
        const rawClause = clauses[cIdx] ?? '';
        const rawClean = normalizeViClause(rawClause, false);
        const strippedClean = normalizeViClause(rawClause, true);
        if (!rawClean && !strippedClean) continue;

        let clausePts = 0;
        if (rawClean === cleanFoldedQuery) {
          clausePts = sIdx === 0 && vIdx === 0 && cIdx === 0 ? 52 : sIdx === 0 ? 46 : 42;
        } else if (strippedClean === cleanFoldedQuery) {
          clausePts = sIdx === 0 ? 40 : 36;
        } else if (
          cleanFoldedQuery &&
          (rawClean.includes(cleanFoldedQuery) || strippedClean.includes(cleanFoldedQuery))
        ) {
          clausePts = sIdx === 0 ? 30 : 25;
        }

        if (clausePts > 0 && queryHasDiacritics && cleanRawQuery) {
          const rawDiac = normalizeViWithDiacritics(rawClause);
          if (rawDiac === cleanRawQuery) {
            clausePts += 8;
          } else if (rawDiac.includes(cleanRawQuery)) {
            clausePts += 4;
          }
        }

        if (clausePts > points) points = clausePts;
      }

      if (points === 0) {
        const foldedVi = normalizeViClause(vi, true);
        if (cleanFoldedQuery && foldedVi.includes(cleanFoldedQuery)) {
          points = 24;
        } else if (tokens.length > 0 && tokens.every((tok) => foldedVi.includes(tok))) {
          points = 16;
        } else if (tokens.length > 0 && tokens.some((tok) => foldedVi.includes(tok))) {
          points = 8;
        }
      }

      if (points > bestMatchPoints) {
        bestMatchPoints = points;
        bestPos = sense.pos ? sense.pos.slice(0, 32) : null;
        bestPreview = truncatePreview(vi);
      }
    }
  }

  // Smooth log frequency curve: rank 1 -> +36, rank 500 -> +20, rank 5,000 -> +12, rank 50,000 -> +5; unranked -> -16
  const freqPoints =
    freqRank !== null && freqRank > 0 ? Math.max(2, 36 - Math.log10(freqRank + 1) * 6.5) : -16;

  // SQLite bm25() is negative (more negative = better match); clamp contribution to [0, 8]
  const bm25Points = ftsRank !== null ? Math.min(8, Math.max(0, -ftsRank * 0.5)) : 0;

  return {
    pos: bestPos,
    viPreview: bestPreview,
    compositeScore: bestMatchPoints + freqPoints + bm25Points,
  };
}

export function extractEnViPreview(
  sensesJson: string,
  rawQuery?: string,
  foldedQuery?: string,
  freqRank: number | null = null,
  ftsRank: number | null = null,
): ViPreviewScore {
  try {
    const senses = JSON.parse(sensesJson) as EnViSense[];
    if (senses.length === 0) return { pos: null, viPreview: '', compositeScore: -100 };
    if (foldedQuery) {
      return scoreVietnameseCandidate(
        senses,
        rawQuery ?? foldedQuery,
        foldedQuery,
        freqRank,
        ftsRank,
      );
    }
    const first = senses[0];
    return {
      pos: first?.pos ? first.pos.slice(0, 32) : null,
      viPreview: truncatePreview(first?.vi[0] ?? ''),
      compositeScore: 0,
    };
  } catch {
    return { pos: null, viPreview: '', compositeScore: -100 };
  }
}
