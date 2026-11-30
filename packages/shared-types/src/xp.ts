/** XP level curve (ADR 0023): reaching level L costs 100 * (L - 1) * L / 2 total XP. */
export const XP_LEVEL_STEP = 100;

/** Highest XP counted (the `integer` column maximum); larger or infinite XP counts as this. */
export const XP_MAX = 2_147_483_647;

export interface LevelProgress {
  readonly level: number;
  readonly totalXp: number;
  readonly levelStartXp: number;
  readonly nextLevelXp: number;
  readonly xpIntoLevel: number;
  readonly xpForLevel: number;
  /** xpIntoLevel / xpForLevel, in [0, 1). */
  readonly ratio: number;
}

/** Total XP at which `level` begins (levels are whole numbers, a fraction is floored); level 1 or below (or non-finite) starts at 0. */
export function levelStartXp(level: number): number {
  const whole = Math.floor(level);
  if (!Number.isFinite(whole) || whole <= 1) return 0;
  return (XP_LEVEL_STEP * (whole - 1) * whole) / 2;
}

function sanitiseXp(totalXp: number): number {
  if (Number.isNaN(totalXp)) return 0;
  return Math.min(XP_MAX, Math.max(0, Math.floor(totalXp)));
}

/** Level (from 1) for a total XP; invalid input counts as 0 XP. */
export function levelOf(totalXp: number): number {
  const xp = sanitiseXp(totalXp);
  let n = Math.floor((Math.sqrt(1 + (8 * xp) / XP_LEVEL_STEP) - 1) / 2);
  while (levelStartXp(n + 2) <= xp) n++;
  while (n > 0 && levelStartXp(n + 1) > xp) n--;
  return n + 1;
}

export function levelProgressOf(totalXp: number): LevelProgress {
  const xp = sanitiseXp(totalXp);
  const level = levelOf(xp);
  const start = levelStartXp(level);
  const next = levelStartXp(level + 1);
  const xpForLevel = next - start;
  const xpIntoLevel = xp - start;
  return {
    level,
    totalXp: xp,
    levelStartXp: start,
    nextLevelXp: next,
    xpIntoLevel,
    xpForLevel,
    ratio: xpIntoLevel / xpForLevel,
  };
}
