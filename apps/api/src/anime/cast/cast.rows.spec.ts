import { describe, expect, it } from 'vitest';
import type {
  AnimeCastPage as AnimeCastPageRow,
  Prisma,
} from '../../generated/prisma/client';
import {
  fromCharactersRow,
  fromStaffRow,
  STAFF_PART,
  toCharactersRow,
  toStaffRow,
  voicesPart,
} from './cast.rows';
import type {
  CastCharacter,
  CharacterRef,
  StaffCredit,
} from '../sources/source.types';

const person = (anilistId: number, name: string): CharacterRef => ({
  anilistId,
  name,
  nativeName: null,
  imageUrl: 'https://s4.anilist.co/person.jpg',
  favourites: 12,
});
const character: CastCharacter = {
  character: person(40882, 'Synthetic Hero'),
  role: 'MAIN',
  voices: [
    { person: person(1, 'Voice One'), note: 'child', dubGroup: null },
    { person: person(2, 'Voice Two'), note: null, dubGroup: 'Group' },
  ],
};
const silent: CastCharacter = {
  character: person(5, 'No Voice'),
  role: 'BACKGROUND',
  voices: [],
};
const credit: StaffCredit = {
  person: person(9, 'Synthetic Director'),
  role: 'Director',
};
const fetchedAt = new Date('2026-12-19T10:00:00Z');

/** What PostgreSQL gives back: the JSON round-tripped, or any value a test hands in. */
const stored = (
  data: ReturnType<typeof toStaffRow>,
  json: unknown = JSON.parse(JSON.stringify(data.entries)),
) =>
  ({
    animeId: 'a',
    part: STAFF_PART,
    page: 3,
    fetchedAt: data.fetchedAt,
    hasNextPage: data.hasNextPage,
    voiceCount: data.voiceCount,
    entries: json as Prisma.JsonValue,
  }) satisfies AnimeCastPageRow;

describe('anime_cast_page rows', () => {
  it('names the part of a language', () => {
    expect(voicesPart('JAPANESE')).toBe('voices:JAPANESE');
  });

  it('round-trips characters and counts their voice credits', () => {
    const row = toCharactersRow(
      { entries: [character, silent], hasNextPage: true },
      fetchedAt,
    );

    expect(row.voiceCount).toBe(2);
    expect(fromCharactersRow(stored(row))).toEqual({
      page: 3,
      entries: [character, silent],
      hasNextPage: true,
      fetchedAt,
      voiceCount: 2,
    });
  });

  it('round-trips staff with no voice credit', () => {
    const row = toStaffRow(
      { entries: [credit], hasNextPage: false },
      fetchedAt,
    );

    expect(row.voiceCount).toBe(0);
    expect(fromStaffRow(stored(row))?.entries).toEqual([credit]);
  });

  it('reads an empty page', () => {
    const row = toStaffRow({ entries: [], hasNextPage: false }, fetchedAt);

    expect(fromStaffRow(stored(row))?.entries).toEqual([]);
  });

  it('counts a row whose JSON is not an array as missing', () => {
    const row = toStaffRow({ entries: [], hasNextPage: false }, fetchedAt);

    expect(fromStaffRow(stored(row, { not: 'a list' }))).toBeNull();
    expect(fromCharactersRow(stored(row, 'text'))).toBeNull();
    expect(fromCharactersRow(stored(row, null))).toBeNull();
  });

  it('counts a row with one invalid entry as missing, not as a shorter page', () => {
    const row = toCharactersRow(
      { entries: [character], hasNextPage: false },
      fetchedAt,
    );
    const entries = JSON.parse(JSON.stringify(row.entries)) as unknown[];

    expect(fromCharactersRow(stored(row, [...entries, 42]))).toBeNull();
    expect(
      fromCharactersRow(
        stored(row, [{ ...(entries[0] as object), role: 'X' }]),
      ),
    ).toBeNull();
    expect(
      fromCharactersRow(
        stored(row, [{ ...(entries[0] as object), voices: undefined }]),
      ),
    ).toBeNull();
    expect(
      fromCharactersRow(
        stored(row, [{ ...(entries[0] as object), voices: [{ person: {} }] }]),
      ),
    ).toBeNull();
  });

  it('counts staff stored in the old or a foreign shape as missing', () => {
    const row = toStaffRow(
      { entries: [credit], hasNextPage: false },
      fetchedAt,
    );

    expect(
      fromStaffRow(stored(row, [{ id: 9, name: 'x', role: 'Director' }])),
    ).toBeNull();
    expect(
      fromStaffRow(stored(row, [{ person: credit.person, role: '' }])),
    ).toBeNull();
  });

  it('drops a stored image that is not an AniList https URL', () => {
    const row = toStaffRow(
      { entries: [credit], hasNextPage: false },
      fetchedAt,
    );
    const entries = [
      {
        person: { ...credit.person, imageUrl: 'http://evil.test/a.jpg' },
        role: 'Director',
      },
    ];

    expect(
      fromStaffRow(stored(row, entries))?.entries[0]?.person.imageUrl,
    ).toBeNull();
  });

  it('counts a characters row whose voice count differs from its entries as missing', () => {
    const row = toCharactersRow(
      { entries: [character], hasNextPage: false },
      fetchedAt,
    );

    expect(fromCharactersRow({ ...stored(row), voiceCount: 1 })).toBeNull();
    expect(fromCharactersRow({ ...stored(row), voiceCount: 0 })).toBeNull();
    expect(fromCharactersRow({ ...stored(row), voiceCount: 2 })).not.toBeNull();
  });

  it('counts a page of more than 25 entries as missing, and accepts exactly 25', () => {
    const credits = (count: number) =>
      toStaffRow(
        {
          entries: Array.from({ length: count }, () => credit),
          hasNextPage: true,
        },
        fetchedAt,
      );

    expect(fromStaffRow(stored(credits(25)))?.entries).toHaveLength(25);
    expect(fromStaffRow(stored(credits(26)))).toBeNull();
  });

  it('counts a character with more than 5 voices as missing, and accepts exactly 5', () => {
    const voices = (count: number): CastCharacter => ({
      ...character,
      voices: Array.from({ length: count }, (_, index) => ({
        person: person(100 + index, `Voice ${index}`),
        note: null,
        dubGroup: null,
      })),
    });
    const read = (count: number) =>
      fromCharactersRow(
        stored(
          toCharactersRow(
            { entries: [voices(count)], hasNextPage: false },
            fetchedAt,
          ),
        ),
      );

    expect(read(5)?.voiceCount).toBe(5);
    expect(read(6)).toBeNull();
  });

  it('keeps a page with an invalid optional field, as null', () => {
    const row = toStaffRow(
      { entries: [credit], hasNextPage: false },
      fetchedAt,
    );
    const entries = [
      { person: { ...credit.person, favourites: -3 }, role: 'Director' },
    ];

    expect(
      fromStaffRow(stored(row, entries))?.entries[0]?.person.favourites,
    ).toBeNull();
  });
});
