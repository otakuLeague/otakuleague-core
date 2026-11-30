import type { WatchlistStatus } from '../generated/prisma/client';

export const XP_POINTS = { episodeWatched: 5, animeCompleted: 50 } as const;
export const XP_DAILY_CAP = 200;

/** What XP has already been credited for one anime, so progress is never paid twice. */
export interface AnimeXpCredit {
  readonly episodesCredited: number;
  readonly completionCredited: boolean;
}

export const NO_ANIME_XP_CREDIT: AnimeXpCredit = {
  episodesCredited: 0,
  completionCredited: false,
};

/** XP awarded so far on one UTC day. */
export interface DailyXp {
  readonly day: string;
  readonly points: number;
}

export interface WatchProgress {
  readonly status: WatchlistStatus;
  readonly episodesWatched: number;
}

export type XpAwardDecision =
  | {
      readonly kind: 'awarded';
      readonly points: number;
      readonly credit: AnimeXpCredit;
      readonly dailyXp: DailyXp;
    }
  | {
      readonly kind: 'not_awarded';
      readonly reason: 'nothing_new' | 'daily_cap_reached';
      readonly credit: AnimeXpCredit;
    };

export interface XpAwardInput {
  readonly progress: WatchProgress;
  readonly credit: AnimeXpCredit;
  readonly dailyXp: DailyXp | null;
  readonly occurredAt: Date;
}

/** UTC calendar day (YYYY-MM-DD) of an instant. */
export function utcDayOf(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

/** Largest count kept, so a credit always fits an `integer` column. */
const WHOLE_COUNT_MAX = 2_147_483_647;

function wholeCount(count: number): number {
  if (Number.isNaN(count)) return 0;
  return Math.min(WHOLE_COUNT_MAX, Math.max(0, Math.floor(count)));
}

/**
 * Decides the XP for a watchlist change: only episodes and a completion not yet credited earn XP,
 * capped per UTC day. The returned credit already includes what was earned or capped away, so
 * un-completing and re-completing never pays twice.
 */
export function xpAwardFor(input: XpAwardInput): XpAwardDecision {
  const { progress, credit, dailyXp, occurredAt } = input;
  const watched = wholeCount(progress.episodesWatched);
  const credited = wholeCount(credit.episodesCredited);
  const completed = progress.status === 'COMPLETED';

  const newEpisodes = Math.max(0, watched - credited);
  const newCompletion = completed && !credit.completionCredited;
  const earned =
    newEpisodes * XP_POINTS.episodeWatched +
    (newCompletion ? XP_POINTS.animeCompleted : 0);
  if (earned === 0)
    return { kind: 'not_awarded', reason: 'nothing_new', credit };

  const day = utcDayOf(occurredAt);
  const awardedToday = dailyXp?.day === day ? wholeCount(dailyXp.points) : 0;
  const points = Math.min(earned, Math.max(0, XP_DAILY_CAP - awardedToday));
  const advancedCredit: AnimeXpCredit = {
    episodesCredited: Math.max(credited, watched),
    completionCredited: credit.completionCredited || completed,
  };
  if (points === 0) {
    return {
      kind: 'not_awarded',
      reason: 'daily_cap_reached',
      credit: advancedCredit,
    };
  }
  return {
    kind: 'awarded',
    points,
    credit: advancedCredit,
    dailyXp: { day, points: awardedToday + points },
  };
}
