import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  levelOf,
  levelProgressOf,
  levelStartXp,
  XP_MAX,
} from '@otakuleague/shared-types';

const LEVEL_CASES: readonly (readonly [number, number])[] = [
  [-50, 1],
  [0, 1],
  [99, 1],
  [99.9, 1],
  [100, 2],
  [100.9, 2],
  [299, 2],
  [300, 3],
  [599, 3],
  [600, 4],
  [999, 4],
  [1000, 5],
  [4500, 10],
  [122500, 50],
  [2147483647, 6554],
  [Number.NaN, 1],
  [Number.POSITIVE_INFINITY, 6554],
  [1e40, 6554],
  [Number.MAX_VALUE, 6554],
  [XP_MAX + 1, 6554],
];

void describe('levelOf', () => {
  for (const [xp, level] of LEVEL_CASES) {
    void it(`${xp} XP is level ${level}`, () => {
      assert.equal(levelOf(xp), level);
    });
  }

  void it('flips exactly at every level boundary up to 2^31 - 1 XP', () => {
    for (let level = 2; level <= 6554; level++) {
      const start = levelStartXp(level);
      assert.equal(levelOf(start), level);
      assert.equal(levelOf(start - 1), level - 1);
    }
  });
});

void describe('levelStartXp', () => {
  const cases: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 0],
    [2, 100],
    [3, 300],
    [4, 600],
    [5, 1000],
  ];
  for (const [level, xp] of cases) {
    void it(`level ${level} starts at ${xp} XP`, () => {
      assert.equal(levelStartXp(level), xp);
    });
  }

  void it('floors a fractional level', () => {
    assert.equal(levelStartXp(2.5), levelStartXp(2));
  });

  void it('is 0 for a non-finite level', () => {
    assert.equal(levelStartXp(Number.NaN), 0);
  });
});

void describe('levelProgressOf', () => {
  void it('starts at level 1 with no progress', () => {
    assert.deepEqual(levelProgressOf(0), {
      level: 1,
      totalXp: 0,
      levelStartXp: 0,
      nextLevelXp: 100,
      xpIntoLevel: 0,
      xpForLevel: 100,
      ratio: 0,
    });
  });

  void it('reports a quarter through level 2 at 150 XP', () => {
    assert.deepEqual(levelProgressOf(150), {
      level: 2,
      totalXp: 150,
      levelStartXp: 100,
      nextLevelXp: 300,
      xpIntoLevel: 50,
      xpForLevel: 200,
      ratio: 0.25,
    });
  });

  void it('keeps the ratio below 1 on the last XP of a level', () => {
    const progress = levelProgressOf(299);
    assert.equal(progress.ratio, 199 / 200);
    assert.ok(progress.ratio < 1);
  });

  void it('resets the ratio on a level boundary', () => {
    const progress = levelProgressOf(300);
    assert.equal(progress.level, 3);
    assert.equal(progress.ratio, 0);
  });

  void it('treats negative XP as 0', () => {
    assert.deepEqual(levelProgressOf(-5), levelProgressOf(0));
  });
});
