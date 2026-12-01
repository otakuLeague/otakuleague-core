import { USERNAME_PATTERN } from './auth';

/** Longest bio, in code points (ADR 0024). */
export const BIO_MAX = 300;

export type ProfileVisibility = 'public' | 'private';

/** A section whose source is not built yet: never a fake zero (ADR 0024). */
export interface NotYetAvailable {
  readonly state: 'not_available';
}

/** Initials on a gradient; the API derives the hue from the user id, so the id is never published. */
export interface ProfileAvatar {
  readonly kind: 'initials';
  /** 0 to 359. */
  readonly hue: number;
}

/** What a visitor sees whatever the visibility. Sections turn into `ready` variants slice by slice. */
export interface ProfileHeader {
  readonly username: string;
  readonly avatar: ProfileAvatar;
  /** UTC day of sign-up, YYYY-MM-DD. */
  readonly joinedOn: string;
  readonly xp: NotYetAvailable;
  readonly seasonRank: NotYetAvailable;
}

export interface PrivateUserProfile extends ProfileHeader {
  readonly visibility: Extract<ProfileVisibility, 'private'>;
}

export interface PublicUserProfile extends ProfileHeader {
  readonly visibility: Extract<ProfileVisibility, 'public'>;
  readonly bio: string | null;
  readonly stats: NotYetAvailable;
  readonly favourites: NotYetAvailable;
  readonly recentActivity: NotYetAvailable;
}

/** GET /users/:username/profile body, discriminated on `visibility` (ADR 0024). */
export type UserProfile = PrivateUserProfile | PublicUserProfile;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict until slice 4 adds the `ready` variant to the type and this guard together (ADR 0024). */
function isSection(value: unknown): boolean {
  return isRecord(value) && value.state === 'not_available';
}

function isAvatar(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.kind === 'initials' &&
    Number.isInteger(value.hue) &&
    Number(value.hue) >= 0 &&
    Number(value.hue) < 360
  );
}

function isCalendarDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

/**
 * True when `value` is a GET /users/:username/profile body: a username sign-up could have accepted,
 * a header, and on `public` a bio of at most BIO_MAX code points plus the three sections.
 */
export function isUserProfile(value: unknown): value is UserProfile {
  if (
    !isRecord(value) ||
    typeof value.username !== 'string' ||
    !USERNAME_PATTERN.test(value.username) ||
    !isAvatar(value.avatar) ||
    !isCalendarDay(value.joinedOn) ||
    !isSection(value.xp) ||
    !isSection(value.seasonRank)
  ) {
    return false;
  }
  switch (value.visibility) {
    case 'private':
      return true;
    case 'public':
      return (
        (value.bio === null ||
          (typeof value.bio === 'string' &&
            value.bio !== '' &&
            [...value.bio].length <= BIO_MAX)) &&
        isSection(value.stats) &&
        isSection(value.favourites) &&
        isSection(value.recentActivity)
      );
    default:
      return false;
  }
}
