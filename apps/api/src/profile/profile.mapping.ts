import type { NotYetAvailable, UserProfile } from '@otakuleague/shared-types';

/** The columns a profile is built from, and nothing else: never the email or the password hash. */
export interface ProfileRow {
  readonly id: string;
  readonly username: string;
  readonly bio: string | null;
  readonly profileVisibility: 'PUBLIC' | 'PRIVATE';
  readonly createdAt: Date;
}

const NOT_AVAILABLE: NotYetAvailable = { state: 'not_available' };

/** 0 to 359 from the first 8 hex digits of the user id: stable across renames, id not published. */
export function avatarHueOf(userId: string): number {
  return Number.parseInt(userId.replaceAll('-', '').slice(0, 8), 16) % 360;
}

/** The UTC calendar day, YYYY-MM-DD. */
export function joinedOnOf(createdAt: Date): string {
  return createdAt.toISOString().slice(0, 10);
}

export function toUserProfile(row: ProfileRow): UserProfile {
  const header = {
    username: row.username,
    avatar: { kind: 'initials', hue: avatarHueOf(row.id) },
    joinedOn: joinedOnOf(row.createdAt),
    xp: NOT_AVAILABLE,
    seasonRank: NOT_AVAILABLE,
  } as const;
  if (row.profileVisibility === 'PRIVATE') {
    return { ...header, visibility: 'private' };
  }
  return {
    ...header,
    visibility: 'public',
    bio: row.bio,
    stats: NOT_AVAILABLE,
    favourites: NOT_AVAILABLE,
    recentActivity: NOT_AVAILABLE,
  };
}
