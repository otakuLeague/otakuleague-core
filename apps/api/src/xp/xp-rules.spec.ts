import { describe, expect, it } from 'vitest';
import type { WatchlistStatus } from '../generated/prisma/client';
import {
  type AnimeXpCredit,
  type DailyXp,
  NO_ANIME_XP_CREDIT,
  utcDayOf,
  type WatchProgress,
  XP_DAILY_CAP,
  xpAwardFor,
  type XpAwardDecision,
} from './xp-rules';

const NOON = new Date('2026-06-15T12:00:00.000Z');
const TODAY = '2026-06-15';

function award(
  status: WatchlistStatus,
  episodesWatched: number,
  credit: AnimeXpCredit = NO_ANIME_XP_CREDIT,
  dailyXp: DailyXp | null = null,
  occurredAt: Date = NOON,
): XpAwardDecision {
  const progress: WatchProgress = { status, episodesWatched };
  return xpAwardFor({ progress, credit, dailyXp, occurredAt });
}

function pointsOf(decision: XpAwardDecision): number {
  return decision.kind === 'awarded' ? decision.points : 0;
}

describe('xpAwardFor: points', () => {
  it.each<[string, WatchlistStatus, number, AnimeXpCredit, number]>([
    ['watching 1 episode', 'WATCHING', 1, NO_ANIME_XP_CREDIT, 5],
    ['watching 12 episodes', 'WATCHING', 12, NO_ANIME_XP_CREDIT, 60],
    ['completed 12 from none', 'COMPLETED', 12, NO_ANIME_XP_CREDIT, 110],
    [
      'completed 12 with 11 credited',
      'COMPLETED',
      12,
      { episodesCredited: 11, completionCredited: false },
      55,
    ],
    [
      'dropped 6 with 3 credited',
      'DROPPED',
      6,
      { episodesCredited: 3, completionCredited: false },
      15,
    ],
    ['completed 0 episodes', 'COMPLETED', 0, NO_ANIME_XP_CREDIT, 50],
    [
      'fractional 2.7 episodes counts 2',
      'WATCHING',
      2.7,
      NO_ANIME_XP_CREDIT,
      10,
    ],
  ])('%s', (_name, status, episodes, credit, points) => {
    expect(pointsOf(award(status, episodes, credit))).toBe(points);
  });

  it('advances the credit when completing from none', () => {
    expect(award('COMPLETED', 12)).toMatchObject({
      kind: 'awarded',
      credit: { episodesCredited: 12, completionCredited: true },
    });
  });

  it('credits a completion with no episodes', () => {
    expect(award('COMPLETED', 0)).toMatchObject({
      points: 50,
      credit: { episodesCredited: 0, completionCredited: true },
    });
  });
});

describe('xpAwardFor: nothing new', () => {
  it.each<[string, WatchlistStatus, number, AnimeXpCredit]>([
    ['watching 0', 'WATCHING', 0, NO_ANIME_XP_CREDIT],
    ['planned 0', 'PLANNED', 0, NO_ANIME_XP_CREDIT],
    [
      'already completed',
      'COMPLETED',
      12,
      { episodesCredited: 12, completionCredited: true },
    ],
    [
      'fewer than credited',
      'WATCHING',
      5,
      { episodesCredited: 12, completionCredited: true },
    ],
    ['NaN episodes', 'WATCHING', Number.NaN, NO_ANIME_XP_CREDIT],
    ['negative episodes', 'WATCHING', -3, NO_ANIME_XP_CREDIT],
  ])('%s', (_name, status, episodes, credit) => {
    expect(award(status, episodes, credit)).toEqual({
      kind: 'not_awarded',
      reason: 'nothing_new',
      credit,
    });
  });

  it('pays nothing for a count below the credit, and only the new episode above it', () => {
    const credit = { episodesCredited: 5, completionCredited: false };
    expect(award('WATCHING', 3, credit).kind).toBe('not_awarded');
    expect(pointsOf(award('WATCHING', 6, credit))).toBe(5);
  });

  it('pays the completion bonus alone when the episodes were already credited', () => {
    const credit = { episodesCredited: 12, completionCredited: false };
    expect(award('COMPLETED', 5, credit)).toMatchObject({
      points: 50,
      credit: { episodesCredited: 12, completionCredited: true },
    });
  });

  it('treats a NaN credit and a negative daily total as zero', () => {
    const decision = award(
      'WATCHING',
      100,
      { episodesCredited: Number.NaN, completionCredited: false },
      { day: TODAY, points: -50 },
    );
    expect(decision).toMatchObject({ kind: 'awarded', points: XP_DAILY_CAP });
    if (decision.kind !== 'awarded') return;
    expect(Number.isInteger(decision.points)).toBe(true);
    expect(decision.dailyXp.points).toBeLessThanOrEqual(XP_DAILY_CAP);
  });

  it('caps a credit at the integer column maximum', () => {
    const decision = award('WATCHING', Number.MAX_VALUE);
    expect(decision).toMatchObject({
      credit: { episodesCredited: 2_147_483_647 },
    });
  });
});

describe('xpAwardFor: daily cap', () => {
  it('caps a huge completion at the daily cap', () => {
    expect(award('COMPLETED', 500)).toEqual({
      kind: 'awarded',
      points: 200,
      credit: { episodesCredited: 500, completionCredited: true },
      dailyXp: { day: TODAY, points: 200 },
    });
  });

  it('caps a huge episode count', () => {
    expect(pointsOf(award('WATCHING', 10000))).toBe(XP_DAILY_CAP);
  });

  it('awards only the remaining room under the cap', () => {
    const decision = award('WATCHING', 2, NO_ANIME_XP_CREDIT, {
      day: TODAY,
      points: 195,
    });
    expect(decision).toMatchObject({
      points: 5,
      dailyXp: { day: TODAY, points: 200 },
    });
  });

  it('reports the cap reached and still advances the credit', () => {
    expect(
      award('WATCHING', 1, NO_ANIME_XP_CREDIT, { day: TODAY, points: 200 }),
    ).toEqual({
      kind: 'not_awarded',
      reason: 'daily_cap_reached',
      credit: { episodesCredited: 1, completionCredited: false },
    });
  });

  it('treats a total above the cap as reached', () => {
    const decision = award('WATCHING', 1, NO_ANIME_XP_CREDIT, {
      day: TODAY,
      points: 250,
    });
    expect(decision).toMatchObject({
      kind: 'not_awarded',
      reason: 'daily_cap_reached',
    });
  });

  it('starts a fresh total when the stored day is yesterday', () => {
    const decision = award('WATCHING', 1, NO_ANIME_XP_CREDIT, {
      day: '2026-06-14',
      points: 200,
    });
    expect(decision).toMatchObject({
      points: 5,
      dailyXp: { day: TODAY, points: 5 },
    });
  });
});

describe('UTC day boundary', () => {
  const lastDay = { day: '2026-12-31', points: 200 };

  it('keeps the cap until the last millisecond of the day', () => {
    const decision = award(
      'WATCHING',
      1,
      NO_ANIME_XP_CREDIT,
      lastDay,
      new Date('2026-12-31T23:59:59.999Z'),
    );
    expect(decision).toMatchObject({
      kind: 'not_awarded',
      reason: 'daily_cap_reached',
    });
  });

  it('resets at midnight UTC', () => {
    const decision = award(
      'WATCHING',
      1,
      NO_ANIME_XP_CREDIT,
      lastDay,
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(decision).toMatchObject({
      points: 5,
      dailyXp: { day: '2027-01-01', points: 5 },
    });
  });

  it('names the UTC day of an offset instant', () => {
    expect(utcDayOf(new Date('2027-01-01T08:59:00+09:00'))).toBe('2026-12-31');
  });
});

describe('xpAwardFor: sequences', () => {
  interface SequenceState {
    readonly credit: AnimeXpCredit;
    readonly dailyXp: DailyXp | null;
    readonly total: number;
  }

  function step(
    state: SequenceState,
    status: WatchlistStatus,
    episodes: number,
  ) {
    const decision = xpAwardFor({
      progress: { status, episodesWatched: episodes },
      credit: state.credit,
      dailyXp: state.dailyXp,
      occurredAt: NOON,
    });
    return decision.kind === 'awarded'
      ? {
          credit: decision.credit,
          dailyXp: decision.dailyXp,
          total: state.total + decision.points,
        }
      : { ...state, credit: decision.credit };
  }
  const start: SequenceState = {
    credit: NO_ANIME_XP_CREDIT,
    dailyXp: null,
    total: 0,
  };

  it('a replayed identical PUT x10 totals only the first award', () => {
    let state = start;
    for (let i = 0; i < 10; i++) state = step(state, 'COMPLETED', 12);
    expect(state.total).toBe(110);
  });

  it('completed, dropped with fewer episodes, completed x10 totals 110', () => {
    let state = start;
    for (let i = 0; i < 10; i++) {
      state = step(state, 'COMPLETED', 12);
      state = step(state, 'DROPPED', 4);
    }
    expect(state.total).toBe(110);
  });

  it('keeps the advanced credit after the cap is reached', () => {
    let state = step(start, 'WATCHING', 100);
    expect(state.total).toBe(200);
    state = step(state, 'WATCHING', 110);
    expect(state.total).toBe(200);
    expect(state.credit.episodesCredited).toBe(110);
    const again = xpAwardFor({
      progress: { status: 'WATCHING', episodesWatched: 110 },
      credit: state.credit,
      dailyXp: state.dailyXp,
      occurredAt: new Date('2026-06-16T00:00:00.000Z'),
    });
    expect(again).toMatchObject({ kind: 'not_awarded', reason: 'nothing_new' });
  });

  it('complete, un-complete, complete x10 totals 110', () => {
    let state = start;
    for (let i = 0; i < 10; i++) {
      state = step(state, 'COMPLETED', 12);
      state = step(state, 'WATCHING', 12);
    }
    expect(state.total).toBe(110);
  });

  it('adding and removing one episode x10 totals 5', () => {
    let state = start;
    for (let i = 0; i < 10; i++) {
      state = step(state, 'WATCHING', 1);
      state = step(state, 'WATCHING', 0);
    }
    expect(state.total).toBe(5);
  });

  it('never mutates its inputs', () => {
    const credit = Object.freeze({
      episodesCredited: 2,
      completionCredited: false,
    });
    const dailyXp = Object.freeze({ day: TODAY, points: 10 });
    const progress = Object.freeze({
      status: 'COMPLETED' as const,
      episodesWatched: 12,
    });
    const occurredAt = new Date(NOON);
    xpAwardFor({ progress, credit, dailyXp, occurredAt });
    expect(credit).toEqual({ episodesCredited: 2, completionCredited: false });
    expect(dailyXp).toEqual({ day: TODAY, points: 10 });
    expect(occurredAt.getTime()).toBe(NOON.getTime());
  });
});
