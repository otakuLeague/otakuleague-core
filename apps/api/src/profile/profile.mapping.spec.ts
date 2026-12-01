import { describe, expect, it } from 'vitest';
import {
  avatarHueOf,
  joinedOnOf,
  type ProfileRow,
  toUserProfile,
} from './profile.mapping';

const ROW: ProfileRow = {
  id: '00000000-0000-4000-8000-0000000000a1',
  username: 'Frieren',
  bio: 'Mage.\nSlow traveller.',
  profileVisibility: 'PUBLIC',
  createdAt: new Date('2026-11-30T23:59:59.999Z'),
};
const SECTION = { state: 'not_available' };

describe('toUserProfile', () => {
  it('gives a private profile the header keys and nothing else', () => {
    const profile = toUserProfile({ ...ROW, profileVisibility: 'PRIVATE' });

    expect(Object.keys(profile).sort()).toEqual(
      [
        'avatar',
        'joinedOn',
        'seasonRank',
        'username',
        'visibility',
        'xp',
      ].sort(),
    );
    expect(profile).toMatchObject({
      visibility: 'private',
      username: 'Frieren',
    });
  });

  it('adds bio and the three sections to a public profile', () => {
    const profile = toUserProfile(ROW);

    expect(Object.keys(profile).sort()).toEqual(
      [
        'avatar',
        'bio',
        'favourites',
        'joinedOn',
        'recentActivity',
        'seasonRank',
        'stats',
        'username',
        'visibility',
        'xp',
      ].sort(),
    );
    expect(profile).toMatchObject({
      visibility: 'public',
      bio: 'Mage.\nSlow traveller.',
      stats: SECTION,
      favourites: SECTION,
      recentActivity: SECTION,
      xp: SECTION,
      seasonRank: SECTION,
    });
  });

  it('keeps a missing bio as null', () => {
    expect(toUserProfile({ ...ROW, bio: null })).toMatchObject({ bio: null });
  });

  it('never carries the user id', () => {
    expect(JSON.stringify(toUserProfile(ROW))).not.toContain(ROW.id);
  });
});

describe('avatarHueOf', () => {
  it('is stable and inside 0 to 359 for any id', () => {
    const ids = [
      '00000000-0000-4000-8000-000000000000',
      'ffffffff-ffff-4fff-bfff-ffffffffffff',
      '12345678-1234-4234-8234-123456789abc',
    ];
    for (const id of ids) {
      const hue = avatarHueOf(id);
      expect(Number.isInteger(hue)).toBe(true);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
      expect(avatarHueOf(id)).toBe(hue);
    }
  });

  it('reads the first 8 hex digits modulo 360', () => {
    expect(avatarHueOf('0000010e-0000-4000-8000-000000000000')).toBe(
      0x10e % 360,
    );
    expect(avatarHueOf('ffffffff-ffff-4fff-bfff-ffffffffffff')).toBe(
      0xffffffff % 360,
    );
  });
});

describe('joinedOnOf', () => {
  it('is the UTC day around midnight', () => {
    expect(joinedOnOf(new Date('2026-11-30T23:59:59.999Z'))).toBe('2026-11-30');
    expect(joinedOnOf(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01');
  });
});
