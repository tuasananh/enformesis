export interface DiffSegment {
  type: 'same' | 'wrong' | 'missing' | 'extra';
  value: string;
}

export interface SpellingGradeResult {
  status: 'exact' | 'uk_us_match' | 'accepted_variant' | 'close' | 'wrong';
  passed: boolean;
  distance: number;
  matchedTarget: string;
  diffs: DiffSegment[];
}

const UK_TO_US_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['colour', 'color'],
  ['behaviour', 'behavior'],
  ['favour', 'favor'],
  ['honour', 'honor'],
  ['labour', 'labor'],
  ['neighbour', 'neighbor'],
  ['flavour', 'flavor'],
  ['humour', 'humor'],
  ['rumour', 'rumor'],
  ['centre', 'center'],
  ['metre', 'meter'],
  ['litre', 'liter'],
  ['theatre', 'theater'],
  ['fibre', 'fiber'],
  ['organise', 'organize'],
  ['realise', 'realize'],
  ['recognise', 'recognize'],
  ['analyse', 'analyze'],
  ['criticise', 'criticize'],
  ['emphasise', 'emphasize'],
  ['specialise', 'specialize'],
  ['minimise', 'minimize'],
  ['maximise', 'maximize'],
  ['apologise', 'apologize'],
  ['characterise', 'characterize'],
  ['summarise', 'summarize'],
  ['prioritise', 'prioritize'],
  ['memorise', 'memorize'],
  ['utilise', 'utilize'],
  ['defence', 'defense'],
  ['offence', 'offense'],
  ['licence', 'license'],
  ['practise', 'practice'],
  ['catalogue', 'catalog'],
  ['dialogue', 'dialog'],
  ['programme', 'program'],
  ['travelling', 'traveling'],
  ['travelled', 'traveled'],
  ['cancelled', 'canceled'],
  ['cancelling', 'canceling'],
  ['labelled', 'labeled'],
  ['labelling', 'labeling'],
  ['modelled', 'modeled'],
  ['modelling', 'modeling'],
  ['counselled', 'counseled'],
  ['marvellous', 'marvelous'],
  ['fulfil', 'fulfill'],
  ['enrol', 'enroll'],
  ['skilful', 'skillful'],
  ['jewellery', 'jewelry'],
  ['grey', 'gray'],
  ['cheque', 'check'],
  ['tyre', 'tire'],
  ['ageing', 'aging'],
  ['judgement', 'judgment'],
  ['acknowledgement', 'acknowledgment'],
  ['archaeology', 'archeology'],
  ['paediatric', 'pediatric'],
  ['anaemia', 'anemia'],
  ['manoeuvre', 'maneuver'],
];

const UK_US_MAP = new Map<string, string>();
for (const [uk, us] of UK_TO_US_PAIRS) {
  UK_US_MAP.set(uk, us);
  UK_US_MAP.set(us, uk);
}

export function normalizeSpelling(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\s+/g, ' ');
}

function toAlternateUkUs(normalized: string): string {
  return normalized
    .split(' ')
    .map((tok) => UK_US_MAP.get(tok) ?? tok)
    .join(' ');
}

function computeCharDiff(typed: string, expected: string): { distance: number; diffs: DiffSegment[] } {
  const m = typed.length;
  const n = expected.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = typed[i - 1] === expected[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost
      );
    }
  }

  // Backtrack to produce character-level diff segments
  const raw: DiffSegment[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && typed[i - 1] === expected[j - 1] && dp[i]![j] === dp[i - 1]![j - 1]) {
      raw.push({ type: 'same', value: expected[j - 1]! });
      i--;
      j--;
    } else if (i > 0 && j > 0 && dp[i]![j] === dp[i - 1]![j - 1]! + 1) {
      raw.push({ type: 'wrong', value: expected[j - 1]! });
      i--;
      j--;
    } else if (j > 0 && dp[i]![j] === dp[i]![j - 1]! + 1) {
      raw.push({ type: 'missing', value: expected[j - 1]! });
      j--;
    } else {
      raw.push({ type: 'extra', value: typed[i - 1]! });
      i--;
    }
  }

  raw.reverse();
  // Merge adjacent segments of the same type
  const merged: DiffSegment[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === seg.type) {
      prev.value += seg.value;
    } else {
      merged.push({ ...seg });
    }
  }

  return { distance: dp[m]![n]!, diffs: merged };
}

/**
 * Grades an IELTS Listening dictation/spelling attempt.
 * Accepts exact match, UK/US spelling variants, and explicit acceptedAnswers (e.g. ["15 May", "May 15"]).
 * Any single typo still marks passed = false (matching strict IELTS Listening rules) and highlights exact errors.
 */
export function gradeIeltsSpelling(
  typed: string,
  target: string,
  acceptedAnswers: readonly string[] = []
): SpellingGradeResult {
  const normTyped = normalizeSpelling(typed);
  const normTarget = normalizeSpelling(target);

  if (normTyped === normTarget) {
    return {
      status: 'exact',
      passed: true,
      distance: 0,
      matchedTarget: target,
      diffs: [{ type: 'same', value: normTarget }],
    };
  }

  // Check UK <-> US equivalence
  const altTarget = toAlternateUkUs(normTarget);
  if (altTarget !== normTarget && normTyped === altTarget) {
    return {
      status: 'uk_us_match',
      passed: true,
      distance: 0,
      matchedTarget: altTarget,
      diffs: [{ type: 'same', value: altTarget }],
    };
  }

  // Check explicit accepted answers (also with UK/US normalization)
  for (const acc of acceptedAnswers) {
    const normAcc = normalizeSpelling(acc);
    if (!normAcc) continue;
    if (normTyped === normAcc || normTyped === toAlternateUkUs(normAcc)) {
      return {
        status: 'accepted_variant',
        passed: true,
        distance: 0,
        matchedTarget: acc,
        diffs: [{ type: 'same', value: normTyped }],
      };
    }
  }

  const { distance, diffs } = computeCharDiff(normTyped, normTarget);
  return {
    status: distance <= 2 && normTarget.length >= 4 ? 'close' : 'wrong',
    passed: false,
    distance,
    matchedTarget: target,
    diffs,
  };
}
