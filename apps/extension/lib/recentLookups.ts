import { normalizeLookupTerm } from './popoverHistory';

export const MAX_RECENT_LOOKUPS = 10;

const RECENT_LOOKUPS_KEY = 'enformesis_recent_lookups';

export interface RecentLookupItem {
  term: string;
  saved: boolean;
  lookedUpAt: number;
}

export function upsertRecentLookupList(
  existing: readonly RecentLookupItem[],
  rawTerm: string,
  opts: { saved?: boolean; now?: number; maxItems?: number } = {},
): RecentLookupItem[] {
  const normalized = normalizeLookupTerm(rawTerm);
  if (!normalized) return [...existing];

  const lower = normalized.toLowerCase();
  const prev = existing.find((item) => item.term.toLowerCase() === lower);
  const nextItem: RecentLookupItem = {
    term: normalized,
    saved: opts.saved !== undefined ? opts.saved : (prev?.saved ?? false),
    lookedUpAt: opts.now ?? Date.now(),
  };

  const rest = existing.filter((item) => item.term.toLowerCase() !== lower);
  return [nextItem, ...rest].slice(0, opts.maxItems ?? MAX_RECENT_LOOKUPS);
}

function parseStoredRecentLookups(raw: unknown): RecentLookupItem[] {
  if (!Array.isArray(raw)) return [];
  const items: RecentLookupItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Partial<RecentLookupItem>;
    if (typeof rec.term !== 'string') continue;
    const normalized = normalizeLookupTerm(rec.term);
    if (!normalized) continue;
    items.push({
      term: normalized,
      saved: rec.saved === true,
      lookedUpAt: typeof rec.lookedUpAt === 'number' ? rec.lookedUpAt : 0,
    });
  }
  return items.slice(0, MAX_RECENT_LOOKUPS);
}

export async function readRecentLookups(): Promise<RecentLookupItem[]> {
  const res = await chrome.storage.local.get(RECENT_LOOKUPS_KEY);
  return parseStoredRecentLookups(res[RECENT_LOOKUPS_KEY]);
}

export async function recordRecentLookup(
  term: string,
  opts: { saved?: boolean; now?: number } = {},
): Promise<RecentLookupItem[]> {
  const current = await readRecentLookups();
  const next = upsertRecentLookupList(current, term, opts);
  await chrome.storage.local.set({ [RECENT_LOOKUPS_KEY]: next });
  return next;
}

export async function clearRecentLookups(): Promise<void> {
  await chrome.storage.local.remove(RECENT_LOOKUPS_KEY);
}
