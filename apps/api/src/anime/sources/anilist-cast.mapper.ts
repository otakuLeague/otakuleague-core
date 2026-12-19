import { CAST_PAGE_SIZE } from './anilist.query';
import { CHARACTER_ROLES } from '@otakuleague/shared-types';
import {
  anilistId,
  anilistImageUrl,
  boundedPlainText,
  int4Count,
  isRecord,
  oneOf,
  record,
} from './parse';
import {
  type CastBlock,
  type CastCharacter,
  type CastPage,
  type CastRequest,
  type CharacterRef,
  type StaffCredit,
  type VoiceCredit,
} from './source.types';

/** More voice actors than this for one character and language are cut. */
export const MAX_VOICES_PER_CHARACTER = 5;
/** Voice-actor entries looked at per character, so the work stays bounded. */
const MAX_VOICE_ROLES_LOOKED_AT = 50;

/** A character, voice actor or staff node; null without a numeric id or a full name. */
function personRef(value: unknown): CharacterRef | null {
  const node = record(value);
  const anilist = anilistId(node.id);
  const name = boundedPlainText(record(node.name).full);
  if (anilist === null || name === null) return null;
  return {
    anilistId: anilist,
    name,
    nativeName: boundedPlainText(record(node.name).native),
    imageUrl: anilistImageUrl(record(node.image).large),
    favourites: int4Count(node.favourites),
  };
}

function castVoice(value: unknown): VoiceCredit | null {
  const person = personRef(record(value).voiceActor);
  if (person === null) return null;
  return {
    person,
    note: boundedPlainText(record(value).roleNotes),
    dubGroup: boundedPlainText(record(value).dubGroup),
  };
}

/** An edge without a person or with a role outside the three is dropped, never guessed. */
function castCharacter(value: unknown): CastCharacter | null {
  const edge = record(value);
  const character = personRef(edge.node);
  const role = oneOf(edge.role, CHARACTER_ROLES);
  // AniList answers "no voice actor in this language" with an empty list (checked live,
  // ADR 0025 Learnings): a missing list, or entries none of which is usable, is a broken edge.
  if (
    character === null ||
    role === null ||
    !Array.isArray(edge.voiceActorRoles)
  ) {
    return null;
  }
  const roles: unknown[] = edge.voiceActorRoles;
  const voices = roles
    .slice(0, MAX_VOICE_ROLES_LOOKED_AT)
    .map(castVoice)
    .filter((voice) => voice !== null);
  if (roles.length > 0 && voices.length === 0) return null;
  return { character, role, voices: voices.slice(0, MAX_VOICES_PER_CHARACTER) };
}

function staffCredit(value: unknown): StaffCredit | null {
  const edge = record(value);
  const person = personRef(edge.node);
  const role = boundedPlainText(edge.role);
  return person === null || role === null ? null : { person, role };
}

/**
 * A connection's edges. Null (a degraded answer, never an empty cast) when `edges` is not an
 * array, holds more than one page, `hasNextPage` is not a boolean, or every edge was unusable.
 */
function castBlock<Entry>(
  connection: unknown,
  mapEdge: (edge: unknown) => Entry | null,
): CastBlock<Entry> | null {
  const { edges, pageInfo } = record(connection);
  const hasNextPage = record(pageInfo).hasNextPage;
  if (
    !Array.isArray(edges) ||
    edges.length > CAST_PAGE_SIZE ||
    typeof hasNextPage !== 'boolean'
  ) {
    return null;
  }
  const entries = edges
    .map((edge: unknown) => mapEdge(edge))
    .filter((entry) => entry !== null);
  if (edges.length > 0 && entries.length === 0) return null;
  // An empty page that claims a next one is not a real answer: the filler would walk it.
  if (edges.length === 0 && hasNextPage) return null;
  return { entries, hasNextPage };
}

/**
 * ADR 0025: the `data` of an `ANILIST_CAST_QUERY` answer, for the parts the request asked
 * for. Null when `Media` is missing, is another anime, is adult (anything but `isAdult: false`), or an asked-for
 * part has no edges: a degraded answer must never replace a stored page.
 */
export function mapAniListCast(
  data: unknown,
  anilistId: number,
  request: Pick<CastRequest, 'withCharacters' | 'withStaff'>,
): CastPage | null {
  const media = record(data).Media;
  if (!isRecord(media) || media.isAdult !== false || media.id !== anilistId) {
    return null;
  }
  const characters = request.withCharacters
    ? castBlock(media.characters, castCharacter)
    : null;
  const staff = request.withStaff ? castBlock(media.staff, staffCredit) : null;
  if (
    (request.withCharacters && characters === null) ||
    (request.withStaff && staff === null)
  ) {
    return null;
  }
  return {
    siteUrl: `https://anilist.co/anime/${anilistId}`,
    characters,
    staff,
  };
}
