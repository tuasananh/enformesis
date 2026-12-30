const MS_PER_DAY = 86_400_000;
export const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const DEFAULT_DAY_START = 4;

// Cache Intl.DateTimeFormat instances per timezone so replayCardReviews & batch queries
// avoid repeated ICU formatter allocations on Cloudflare Workers Free (10ms CPU cap).
const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat | null {
  const cached = dtfCache.get(timezone);
  if (cached) return cached;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    if (dtfCache.size > 32) dtfCache.clear();
    dtfCache.set(timezone, fmt);
    return fmt;
  } catch {
    return null;
  }
}

export function computeStudyDay(
  utcMs: number,
  timezone: string = DEFAULT_TIMEZONE,
  dayStart: number = DEFAULT_DAY_START,
): { studyDay: string; tzOffsetMin: number } {
  const safeDate = new Date(utcMs);
  const fmt = getTimezoneFormatter(timezone);

  if (fmt) {
    try {
      const parts = fmt.formatToParts(safeDate);
      const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
      const year = get('year');
      const month = get('month');
      const day = get('day');
      const hour = get('hour') % 24;
      const minute = get('minute');
      const second = get('second');

      const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
      const tzOffsetMin = Math.round((localAsUtc - utcMs) / 60_000);

      // Shift backward by dayStart hours so 02:00 AM counts as previous study day
      const shifted = new Date(localAsUtc - dayStart * 3_600_000);
      const y = shifted.getUTCFullYear();
      const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      const d = String(shifted.getUTCDate()).padStart(2, '0');
      return { studyDay: `${y}-${m}-${d}`, tzOffsetMin };
    } catch {
      // Fall through to UTC fallback
    }
  }

  const shifted = new Date(utcMs - dayStart * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return { studyDay: `${y}-${m}-${d}`, tzOffsetMin: 0 };
}

export function studyDayEpochDays(utcMs: number, timezone: string, dayStart: number): number {
  const { studyDay } = computeStudyDay(utcMs, timezone, dayStart);
  const [yStr, mStr, dStr] = studyDay.split('-');
  return Math.floor(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr)) / MS_PER_DAY);
}
