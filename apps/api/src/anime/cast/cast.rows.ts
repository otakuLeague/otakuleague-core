import { CHARACTER_ROLES, type VoiceLanguage } from '@otakuleague/shared-types';
import type {
  AnimeCastPage as AnimeCastPageRow,
  Prisma,
} from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { PURGE_AFTER_MS } from '../cache-ttl';
import { CAST_PAGE_SIZE } from '../sources/anilist.query';
import { MAX_VOICES_PER_CHARACTER } from '../sources/anilist-cast.mapper';
import {
  anilistId,
  anilistImageUrl,
  boundedPlainText,
  int4Count,
  oneOf,
  record,
} from '../sources/parse';
import type {
  CastBlock,
  CastCharacter,
  CharacterRef,
  StaffCredit,
  VoiceCredit,
} from '../sources/source.types';

// anime_cast_page rows (ADR 0025). The JSON is only ever written by the to*Row functions, but
// a row that no longer validates (the stored shape changed, a hand edit) counts as missing:
// no data migration is needed, the filler fetches the page again. Required fields invalid ->
// row missing; optional fields invalid -> null.

/** `staff`, or `voices:` and one AniList language: the part of a cast one row belongs to. */
export type CastPart = 'staff' | `voices:${VoiceLanguage}`;

export const STAFF_PART: CastPart = 'staff';

export function voicesPart(language: VoiceLanguage): CastPart {
  return `voices:${language}`;
}

/** The last AniList page stored per part (a runaway guard, also a CHECK in the table). */
export const MAX_CAST_PAGE = 200;

/** A stored page and when it was fetched. */
export interface StoredCastPage<Entry> extends CastBlock<Entry> {
  readonly page: number;
  readonly fetchedAt: Date;
  /** Voice credits in the page; 0 for staff. */
  readonly voiceCount: number;
}

/** The pages of one part in page order, and whether any row failed validation (counted as missing). */
export interface StoredCastPart<Entry> {
  readonly pages: readonly StoredCastPage<Entry>[];
  readonly hasInvalidRow: boolean;
}

/** Columns of one page; the JSON is built as plain objects (Prisma's input rejects interfaces). */
interface CastRowData {
  readonly fetchedAt: Date;
  readonly hasNextPage: boolean;
  readonly voiceCount: number;
  /** Plain objects only: Prisma's JSON input rejects interfaces (see toListRow). */
  readonly entries: readonly Prisma.InputJsonObject[];
}

function personJson(person: CharacterRef) {
  return { ...person };
}

export function toCharactersRow(
  block: CastBlock<CastCharacter>,
  fetchedAt: Date,
): CastRowData {
  return {
    fetchedAt,
    hasNextPage: block.hasNextPage,
    voiceCount: block.entries.reduce(
      (sum, entry) => sum + entry.voices.length,
      0,
    ),
    entries: block.entries.map((entry) => ({
      character: personJson(entry.character),
      role: entry.role,
      voices: entry.voices.map((voice) => ({
        ...voice,
        person: personJson(voice.person),
      })),
    })),
  };
}

export function toStaffRow(
  block: CastBlock<StaffCredit>,
  fetchedAt: Date,
): CastRowData {
  return {
    fetchedAt,
    hasNextPage: block.hasNextPage,
    voiceCount: 0,
    entries: block.entries.map((entry) => ({
      person: personJson(entry.person),
      role: entry.role,
    })),
  };
}

function readPerson(value: unknown): CharacterRef | null {
  const raw = record(value);
  const id = anilistId(raw.anilistId);
  const name = boundedPlainText(raw.name);
  if (id === null || name === null) return null;
  return {
    anilistId: id,
    name,
    nativeName: boundedPlainText(raw.nativeName),
    imageUrl: anilistImageUrl(raw.imageUrl),
    favourites: int4Count(raw.favourites),
  };
}

function readVoice(value: unknown): VoiceCredit | null {
  const raw = record(value);
  const person = readPerson(raw.person);
  if (person === null) return null;
  return {
    person,
    note: boundedPlainText(raw.note),
    dubGroup: boundedPlainText(raw.dubGroup),
  };
}

function readCharacter(value: unknown): CastCharacter | null {
  const raw = record(value);
  const character = readPerson(raw.character);
  const role = oneOf(raw.role, CHARACTER_ROLES);
  if (character === null || role === null || !Array.isArray(raw.voices)) {
    return null;
  }
  const voices: unknown[] = raw.voices;
  if (voices.length > MAX_VOICES_PER_CHARACTER) return null;
  const read = voices.map(readVoice);
  if (read.some((voice) => voice === null)) return null;
  return { character, role, voices: read.filter((voice) => voice !== null) };
}

function readStaff(value: unknown): StaffCredit | null {
  const raw = record(value);
  const person = readPerson(raw.person);
  const role = boundedPlainText(raw.role);
  return person === null || role === null ? null : { person, role };
}

function readPage<Entry>(
  row: AnimeCastPageRow,
  readEntry: (value: unknown) => Entry | null,
): StoredCastPage<Entry> | null {
  if (!Array.isArray(row.entries)) return null;
  const values: unknown[] = row.entries;
  if (values.length > CAST_PAGE_SIZE) return null;
  const entries = values.map(readEntry);
  if (entries.some((entry) => entry === null)) return null;
  return {
    page: row.page,
    entries: entries.filter((entry) => entry !== null),
    hasNextPage: row.hasNextPage,
    fetchedAt: row.fetchedAt,
    voiceCount: row.voiceCount,
  };
}

/** Null (missing) when any entry is invalid or the stored voice count differs from the entries'. */
export function fromCharactersRow(
  row: AnimeCastPageRow,
): StoredCastPage<CastCharacter> | null {
  const page = readPage(row, readCharacter);
  if (page === null) return null;
  const voiceCount = page.entries.reduce(
    (sum, entry) => sum + entry.voices.length,
    0,
  );
  return voiceCount === row.voiceCount ? page : null;
}

/** Null (missing) when any entry is invalid. */
export function fromStaffRow(
  row: AnimeCastPageRow,
): StoredCastPage<StaffCredit> | null {
  return readPage(row, readStaff);
}

type CastStore = Pick<PrismaService, 'animeCastPage'>;

/** Stores one page of a part, replacing the page that was there. */
export async function replaceCastPage(
  prisma: CastStore,
  animeId: string,
  part: CastPart,
  page: number,
  row: CastRowData,
): Promise<void> {
  const data = { ...row, entries: [...row.entries] };
  await prisma.animeCastPage.upsert({
    where: { animeId_part_page: { animeId, part, page } },
    create: { animeId, part, page, ...data },
    update: data,
  });
}

/** A part's pages in page order. A row that fails validation is left out and flagged. */
export async function readCastPart<Entry>(
  prisma: CastStore,
  animeId: string,
  part: CastPart,
  readRow: (row: AnimeCastPageRow) => StoredCastPage<Entry> | null,
): Promise<StoredCastPart<Entry>> {
  const rows = await prisma.animeCastPage.findMany({
    where: { animeId, part },
    orderBy: { page: 'asc' },
    take: MAX_CAST_PAGE,
  });
  const pages = rows.map(readRow);
  return {
    pages: pages.filter((page) => page !== null),
    hasInvalidRow: pages.some((page) => page === null),
  };
}

/** A cast that shrank: removes the part's pages after the last one AniList returned. */
export async function deleteCastPagesAbove(
  prisma: CastStore,
  animeId: string,
  part: CastPart,
  lastPage: number,
): Promise<number> {
  const { count } = await prisma.animeCastPage.deleteMany({
    where: { animeId, part, page: { gt: lastPage } },
  });
  return count;
}

/** Rows not refreshed for 30 days, whether or not their anime is listed (a listed anime is kept, its cast expires). */
export async function purgeStaleCastPages(
  prisma: CastStore,
  now: Date,
): Promise<number> {
  const { count } = await prisma.animeCastPage.deleteMany({
    where: { fetchedAt: { lt: new Date(now.getTime() - PURGE_AFTER_MS) } },
  });
  return count;
}
