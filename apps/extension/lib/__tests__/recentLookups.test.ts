import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  clearRecentLookups,
  MAX_RECENT_LOOKUPS,
  readRecentLookups,
  recordRecentLookup,
  upsertRecentLookupList,
} from '../recentLookups';

describe('Popup recent lookup history', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('deduplicates case-insensitively, moves latest to front, and preserves saved flag', () => {
    let list = upsertRecentLookupList([], 'Ubiquitous', { saved: true, now: 100 });
    list = upsertRecentLookupList(list, 'mitigate', { now: 200 });
    list = upsertRecentLookupList(list, 'ubiquitous', { now: 300 });

    expect(list.map((i) => i.term)).toEqual(['ubiquitous', 'mitigate']);
    expect(list[0]?.saved).toBe(true);
    expect(list[0]?.lookedUpAt).toBe(300);
    expect(list[1]?.saved).toBe(false);
  });

  it('ignores invalid/punctuation-only terms and caps list at MAX_RECENT_LOOKUPS', () => {
    let list = upsertRecentLookupList([], '   !!!  ', { now: 1 });
    expect(list).toEqual([]);

    for (let i = 0; i < MAX_RECENT_LOOKUPS + 4; i++) {
      list = upsertRecentLookupList(list, `word${String.fromCharCode(97 + i)}`, { now: i * 10 });
    }
    expect(list).toHaveLength(MAX_RECENT_LOOKUPS);
    expect(list[0]?.term).toBe(`word${String.fromCharCode(97 + MAX_RECENT_LOOKUPS + 3)}`);
  });

  it('persists, marks saved, and clears recent lookups in chrome.storage.local', async () => {
    await recordRecentLookup('roadmap', { now: 1000 });
    await recordRecentLookup('resilient', { now: 2000 });
    await recordRecentLookup('roadmap', { saved: true, now: 3000 });

    const stored = await readRecentLookups();
    expect(stored).toEqual([
      { term: 'roadmap', saved: true, lookedUpAt: 3000 },
      { term: 'resilient', saved: false, lookedUpAt: 2000 },
    ]);

    await clearRecentLookups();
    expect(await readRecentLookups()).toEqual([]);
  });
});
