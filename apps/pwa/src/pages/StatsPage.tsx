import { useLiveQuery } from 'dexie-react-hooks';
import { Flame, Layers, Target, TrendingUp } from 'lucide-react';
import { computeStudyDay } from '@enformesis/shared';
import { db, readSyncMeta } from '../db/dexie';
import { getActiveUserId, useUiStore } from '../store/uiStore';

export function StatsPage() {
  const { user } = useUiStore();
  const userId = getActiveUserId(user);

  const stats = useLiveQuery(async () => {
    const now = Date.now();
    const ninetyDaysAgo = now - 90 * 86_400_000;

    const [cards, recentLogs, mistakes, meta] = await Promise.all([
      db.cards
        .where('[user_id+deleted_at+suspended+fsrs_due_at]')
        .between([userId, 0, 0, 0], [userId, 0, 1, Number.MAX_SAFE_INTEGER], true, true)
        .toArray(),
      // Bounded 90-day range scan (never full-table toArray)
      db.review_logs
        .where('[user_id+reviewed_at]')
        .between([userId, ninetyDaysAgo], [userId, Number.MAX_SAFE_INTEGER], true, true)
        .filter((l) => l.revoked_at === 0)
        .toArray(),
      db.mistakes
        .where('[user_id+deleted_at+client_updated_at]')
        .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
        .toArray(),
      readSyncMeta(userId),
    ]);

    const newCards = cards.filter((c) => c.fsrs_state === 0).length;
    const learningCards = cards.filter((c) => c.fsrs_state === 1 || c.fsrs_state === 3).length;
    const masteredCards = cards.filter((c) => c.fsrs_state === 2 && c.fsrs_stability >= 21).length;
    const reviewingCards = cards.filter((c) => c.fsrs_state === 2 && c.fsrs_stability < 21).length;

    const passedLogs = recentLogs.filter((l) => l.rating >= 2).length;
    const retention =
      recentLogs.length > 0 ? Math.round((passedLogs / recentLogs.length) * 100) : 0;

    // Group active logs by study_day
    const byDay = new Map<string, number>();
    for (const l of recentLogs) {
      byDay.set(l.study_day, (byDay.get(l.study_day) ?? 0) + 1);
    }

    // Compute consecutive streak ending on today's or yesterday's study_day (respecting user timezone + day_start)
    const todayStudy = computeStudyDay(now, meta.timezone, meta.dayStart).studyDay;
    const yesterdayStudy = computeStudyDay(now - 86_400_000, meta.timezone, meta.dayStart).studyDay;
    let streak = 0;
    const anchorDay = byDay.has(todayStudy)
      ? todayStudy
      : byDay.has(yesterdayStudy)
        ? yesterdayStudy
        : null;
    if (anchorDay) {
      let cursor = new Date(`${anchorDay}T12:00:00Z`);
      while (true) {
        const expected = cursor.toISOString().slice(0, 10);
        if (byDay.has(expected)) {
          streak++;
          cursor = new Date(cursor.getTime() - 86_400_000);
        } else {
          break;
        }
      }
    }

    // Weakest IELTS question types
    const mistakeCounts = new Map<string, number>();
    for (const m of mistakes) {
      mistakeCounts.set(m.question_type, (mistakeCounts.get(m.question_type) ?? 0) + 1);
    }
    const topMistakes = Array.from(mistakeCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    // Build last 42 study days (6 weeks) heatmap aligned to user timezone + day_start
    const heatmap: Array<{ day: string; count: number }> = [];
    for (let i = 41; i >= 0; i--) {
      const d = computeStudyDay(now - i * 86_400_000, meta.timezone, meta.dayStart).studyDay;
      heatmap.push({ day: d, count: byDay.get(d) ?? 0 });
    }

    return {
      totalCards: cards.length,
      newCards,
      learningCards,
      reviewingCards,
      masteredCards,
      totalReviews90d: recentLogs.length,
      retention,
      streak,
      heatmap,
      topMistakes,
    };
  }, [userId]);

  if (!stats) {
    return <div className="py-12 text-center text-sm text-stone-muted">Calculating stats…</div>;
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Progress &amp; Retention</h1>
        <p className="text-xs text-stone-muted dark:text-slate-400">
          Unlimited FSRS analytics across Reading &amp; Listening
        </p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-4">
          <div className="flex items-center gap-1.5 text-xs text-stone-500">
            <Flame className="h-3.5 w-3.5 text-amber-500" />
            Streak
          </div>
          <div className="mt-1 text-2xl font-bold">{stats.streak}d</div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-4">
          <div className="flex items-center gap-1.5 text-xs text-stone-500">
            <Target className="h-3.5 w-3.5 text-emerald-600" />
            90d Retention
          </div>
          <div className="mt-1 text-2xl font-bold">{stats.retention}%</div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-4">
          <div className="flex items-center gap-1.5 text-xs text-stone-500">
            <Layers className="h-3.5 w-3.5 text-oxford" />
            Total Cards
          </div>
          <div className="mt-1 text-2xl font-bold">{stats.totalCards}</div>
        </div>
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-4">
          <div className="flex items-center gap-1.5 text-xs text-stone-500">
            <TrendingUp className="h-3.5 w-3.5 text-indigo-500" />
            Mastered (21d+)
          </div>
          <div className="mt-1 text-2xl font-bold">{stats.masteredCards}</div>
        </div>
      </div>

      {/* Mastery Breakdown */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-5 space-y-3">
        <h2 className="text-sm font-semibold">Card Maturity Distribution</h2>
        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="p-3 rounded-xl bg-stone-50 dark:bg-slate-800/60">
            <div className="text-lg font-bold">{stats.newCards}</div>
            <div className="text-[11px] text-stone-500">New</div>
          </div>
          <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30">
            <div className="text-lg font-bold text-amber-800 dark:text-amber-300">
              {stats.learningCards}
            </div>
            <div className="text-[11px] text-amber-700/80 dark:text-amber-400">Learning</div>
          </div>
          <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30">
            <div className="text-lg font-bold text-oxford dark:text-indigo-300">
              {stats.reviewingCards}
            </div>
            <div className="text-[11px] text-indigo-700/80 dark:text-indigo-400">Review</div>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30">
            <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
              {stats.masteredCards}
            </div>
            <div className="text-[11px] text-emerald-700/80 dark:text-emerald-400">Mastered</div>
          </div>
        </div>
      </div>

      {/* 6-Week Review Heatmap */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">6-Week Review Activity</h2>
          <span className="text-xs text-stone-500">{stats.totalReviews90d} reviews (90d)</span>
        </div>
        <div className="grid grid-cols-14 gap-1.5">
          {stats.heatmap.map((cell) => (
            <div
              key={cell.day}
              title={`${cell.day}: ${cell.count} reviews`}
              className={`aspect-square rounded-md ${
                cell.count === 0
                  ? 'bg-stone-100 dark:bg-slate-800'
                  : cell.count < 10
                    ? 'bg-emerald-200 dark:bg-emerald-900/60'
                    : cell.count < 30
                      ? 'bg-emerald-400 dark:bg-emerald-700'
                      : 'bg-emerald-600 dark:bg-emerald-500'
              }`}
            />
          ))}
        </div>
      </div>

      {/* Weakest IELTS Question Types */}
      {stats.topMistakes.length > 0 && (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-5 space-y-3">
          <h2 className="text-sm font-semibold">Most Frequent Study4 Mistake Types</h2>
          <div className="space-y-2">
            {stats.topMistakes.map(([qt, count]) => (
              <div key={qt} className="flex items-center justify-between text-xs">
                <span className="capitalize text-stone-700 dark:text-slate-300">
                  {qt.replace(/_/g, ' ')}
                </span>
                <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                  {count} logged
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
