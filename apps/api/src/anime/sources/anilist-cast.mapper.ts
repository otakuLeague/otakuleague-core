import { CAST_PAGE_SIZE } from './anilist.query';
import { CHARACTER_ROLES } from '@otakuleague/shared-types';
import {
  anilistId,
  anilistImageUrl,
  httpUrl,
  boundedText,
  integer,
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
const MAX_VOICES_PER_CHARACTER = 5;
/** Voice-actor entries looked at per character, so the work stays bounded. */
const MAX_VOICE_ROLES_LOOKED_AT = 50;

/** A character, voice actor or staff node; null without a numeric id or a full name. */
function personRef(value: unknown): CharacterRef | null {
  const node = record(value);
  const anilist = anilistId(node.id);
  const name = boundedText(record(node.name).full);
  if (anilist === null || name === null) return null;
  return {
    anilistId: anilist,
    name,
    nativeName: boundedText(record(node.name).native),
    imageUrl: anilistImageUrl(record(node.image).large),
    favourites: integer(node.favourites),
  };
}

function castVoice(value: unknown): VoiceCredit | null {
  const person = personRef(record(value).voiceActor);
  if (person === null) return null;
  return {
    person,
    note: boundedText(record(value).roleNotes),
    dubGroup: boundedText(record(value).dubGroup),
  };
}

/** An edge without a person or with a role outside the three is dropped, never guessed. */
function castCharacter(value: unknown): CastCharacter | null {
  const edge = record(value);
  const character = personRef(edge.node);
  const role = oneOf(edge.role, CHARACTER_ROLES);
  if (character === null || role === null) return null;
  const roles: unknown[] = Array.isArray(edge.voiceActorRoles)
    ? edge.voiceActorRoles
    : [];
  return {
    character,
    role,
    voices: roles
      .slice(0, MAX_VOICE_ROLES_LOOKED_AT)
      .map(castVoice)
      .filter((voice) => voice !== null)
      .slice(0, MAX_VOICES_PER_CHARACTER),
  };
}

function staffEdge(value: unknown): StaffCredit | null {
  const edge = record(value);
  const person = personRef(edge.node);
  const role = boundedText(edge.role);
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
  return { entries, hasNextPage };
}

/** The anime's page: https on anilist.co only, else null. */
function anilistPageUrl(value: unknown): string | null {
  const url = httpUrl(value);
  return url !== null && /^https:\/\/anilist\.co\//.test(url) ? url : null;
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
  const staff = request.withStaff ? castBlock(media.staff, staffEdge) : null;
  if (
    (request.withCharacters && characters === null) ||
    (request.withStaff && staff === null)
  ) {
    return null;
  }
  return { siteUrl: anilistPageUrl(media.siteUrl), characters, staff };
}
