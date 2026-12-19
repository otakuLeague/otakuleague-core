import type { INestApplication } from '@nestjs/common';
import type { VoiceLanguage } from '@otakuleague/shared-types';
import { VOICE_LANGUAGES } from '@otakuleague/shared-types';
import type { App } from 'supertest/types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service';
import { createTestApp } from '../../testing/test-app';
import { truncateAllTables } from '../../testing/test-database';
import type { CastCharacter, StaffCredit } from '../sources/source.types';
import {
  deleteCastPagesAbove,
  fromCharactersRow,
  fromStaffRow,
  purgeStaleCastPages,
  readCastPart,
  STAFF_PART,
  replaceCastPage,
  toCharactersRow,
  toStaffRow,
  voicesPart,
} from './cast.rows';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-19T12:00:00.000Z');
const ANIME_ID = '00000000-0000-4000-8000-000000016498';
const OTHER_ID = '00000000-0000-4000-8000-000000052991';

const person = (anilistId: number) => ({
  anilistId,
  name: `Person ${anilistId}`,
  nativeName: null,
  imageUrl: null,
  favourites: null,
});
const hero = (id: number): CastCharacter => ({
  character: person(id),
  role: 'MAIN',
  voices: [{ person: person(id + 1000), note: null, dubGroup: null }],
});
const credit = (id: number): StaffCredit => ({
  person: person(id),
  role: 'Director',
});

describe('anime_cast_page (ADR 0025)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const anime = (id: string, lastViewedAt = NOW) =>
    prisma.anime.create({ data: { id, createdAt: NOW, lastViewedAt } });
  const rawPage = (
    part: string,
    page: number,
    animeId = ANIME_ID,
    fetchedAt = NOW,
  ) =>
    prisma.animeCastPage.create({
      data: {
        animeId,
        part,
        page,
        fetchedAt,
        hasNextPage: false,
        voiceCount: 0,
        entries: [],
      },
    });
  const storeCharacters = (
    language: VoiceLanguage,
    page: number,
    ids: number[],
  ) =>
    replaceCastPage(
      prisma,
      ANIME_ID,
      voicesPart(language),
      page,
      toCharactersRow({ entries: ids.map(hero), hasNextPage: true }, NOW),
    );
  const characters = (language: VoiceLanguage) =>
    readCastPart(prisma, ANIME_ID, voicesPart(language), fromCharactersRow);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await truncateAllTables(prisma);
    await anime(ANIME_ID);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('CHECK constraints', () => {
    it.each([0, 201, -1])('refuses page %i', async (page) => {
      await expect(rawPage(STAFF_PART, page)).rejects.toThrow(
        'anime_cast_page_page_check',
      );
    });

    it.each([1, 200])('accepts page %i', async (page) => {
      await rawPage(STAFF_PART, page);

      expect(await prisma.animeCastPage.count()).toBe(1);
    });

    it.each([
      'cast',
      'voices:',
      'voices:japanese',
      'voices:KLINGON',
      'voices:JAPANESE ',
      'Staff',
      '',
    ])('refuses the part %j', async (part) => {
      await expect(rawPage(part, 1)).rejects.toThrow(
        'anime_cast_page_part_check',
      );
    });

    it('accepts the staff and each of the 10 languages', async () => {
      await rawPage(STAFF_PART, 1);
      for (const language of VOICE_LANGUAGES) {
        await rawPage(voicesPart(language), 1);
      }

      expect(await prisma.animeCastPage.count()).toBe(11);
    });

    it('refuses a negative voice count', async () => {
      await expect(
        prisma.animeCastPage.create({
          data: {
            animeId: ANIME_ID,
            part: STAFF_PART,
            page: 1,
            fetchedAt: NOW,
            hasNextPage: false,
            voiceCount: -1,
            entries: [],
          },
        }),
      ).rejects.toThrow('anime_cast_page_voice_count_check');
    });

    it('refuses a page of an anime that does not exist', async () => {
      await expect(rawPage(STAFF_PART, 1, OTHER_ID)).rejects.toThrow(
        'anime_cast_page_anime_id_fkey',
      );
    });
  });

  describe('replace, read, delete above', () => {
    it('reads nothing for a part with no page', async () => {
      expect(await characters('JAPANESE')).toEqual({
        pages: [],
        hasInvalidRow: false,
      });
    });

    it('reads one page', async () => {
      await storeCharacters('JAPANESE', 1, [1]);

      const part = await characters('JAPANESE');

      expect(part.pages).toHaveLength(1);
      expect(part.pages[0]).toMatchObject({
        page: 1,
        hasNextPage: true,
        voiceCount: 1,
        fetchedAt: NOW,
      });
      expect(part.pages[0]?.entries).toEqual([hero(1)]);
    });

    it('reads the pages of a part in page order, and only that part', async () => {
      await storeCharacters('JAPANESE', 3, [3]);
      await storeCharacters('JAPANESE', 1, [1]);
      await storeCharacters('JAPANESE', 2, [2]);
      await storeCharacters('ENGLISH', 1, [9]);
      await replaceCastPage(
        prisma,
        ANIME_ID,
        STAFF_PART,
        1,
        toStaffRow({ entries: [credit(7)], hasNextPage: false }, NOW),
      );

      const japanese = await characters('JAPANESE');
      const staff = await readCastPart(
        prisma,
        ANIME_ID,
        STAFF_PART,
        fromStaffRow,
      );

      expect(japanese.pages.map(({ page }) => page)).toEqual([1, 2, 3]);
      expect(staff.pages[0]?.entries).toEqual([credit(7)]);
    });

    it('replaces a page instead of adding a second one', async () => {
      await storeCharacters('JAPANESE', 1, [1, 2]);
      const later = new Date(NOW.getTime() + DAY_MS);
      await replaceCastPage(
        prisma,
        ANIME_ID,
        voicesPart('JAPANESE'),
        1,
        toCharactersRow({ entries: [hero(5)], hasNextPage: false }, later),
      );

      const part = await characters('JAPANESE');

      expect(await prisma.animeCastPage.count()).toBe(1);
      expect(part.pages[0]).toMatchObject({
        fetchedAt: later,
        hasNextPage: false,
        voiceCount: 1,
      });
      expect(part.pages[0]?.entries).toEqual([hero(5)]);
    });

    it('refuses to store page 201', async () => {
      await expect(storeCharacters('JAPANESE', 201, [1])).rejects.toThrow(
        'anime_cast_page_page_check',
      );
    });

    it('deletes the pages above the last one, of that part only', async () => {
      for (const page of [1, 2, 3, 4])
        await storeCharacters('JAPANESE', page, [page]);
      await storeCharacters('ENGLISH', 4, [4]);

      const deleted = await deleteCastPagesAbove(
        prisma,
        ANIME_ID,
        voicesPart('JAPANESE'),
        2,
      );

      expect(deleted).toBe(2);
      expect(
        (await characters('JAPANESE')).pages.map(({ page }) => page),
      ).toEqual([1, 2]);
      expect((await characters('ENGLISH')).pages).toHaveLength(1);
    });

    it('deletes nothing when no page is above', async () => {
      await storeCharacters('JAPANESE', 1, [1]);

      expect(
        await deleteCastPagesAbove(prisma, ANIME_ID, voicesPart('JAPANESE'), 1),
      ).toBe(0);
      expect(await deleteCastPagesAbove(prisma, ANIME_ID, STAFF_PART, 0)).toBe(
        0,
      );
    });

    it('reads a row with corrupt JSON as missing and says so, keeping the valid pages', async () => {
      await storeCharacters('JAPANESE', 1, [1]);
      await prisma.animeCastPage.create({
        data: {
          animeId: ANIME_ID,
          part: voicesPart('JAPANESE'),
          page: 2,
          fetchedAt: NOW,
          hasNextPage: true,
          voiceCount: 0,
          entries: [{ character: { anilistId: 'x' } }],
        },
      });
      await prisma.animeCastPage.create({
        data: {
          animeId: ANIME_ID,
          part: voicesPart('JAPANESE'),
          page: 3,
          fetchedAt: NOW,
          hasNextPage: true,
          voiceCount: 0,
          entries: { not: 'an array' },
        },
      });

      const part = await characters('JAPANESE');

      expect(part.pages.map(({ page }) => page)).toEqual([1]);
      expect(part.hasInvalidRow).toBe(true);
    });
  });

  describe('lifetime', () => {
    it('deletes the cast with its anime', async () => {
      await storeCharacters('JAPANESE', 1, [1]);
      await anime(OTHER_ID);
      await rawPage(STAFF_PART, 1, OTHER_ID);

      await prisma.anime.delete({ where: { id: ANIME_ID } });

      expect(await prisma.animeCastPage.findMany()).toMatchObject([
        { animeId: OTHER_ID },
      ]);
    });

    it('purges rows not refreshed for more than 30 days, keeps the rest', async () => {
      const exactly30 = new Date(NOW.getTime() - 30 * DAY_MS);
      await rawPage(STAFF_PART, 1, ANIME_ID, new Date(exactly30.getTime() - 1));
      await rawPage(STAFF_PART, 2, ANIME_ID, exactly30);
      await rawPage(STAFF_PART, 3, ANIME_ID, NOW);

      expect(await purgeStaleCastPages(prisma, NOW)).toBe(1);

      expect(
        (await prisma.animeCastPage.findMany({ orderBy: { page: 'asc' } })).map(
          ({ page }) => page,
        ),
      ).toEqual([2, 3]);
    });

    it('purges nothing from an empty table, and expires the cast of an anime that is kept', async () => {
      expect(await purgeStaleCastPages(prisma, NOW)).toBe(0);
      await rawPage(
        STAFF_PART,
        1,
        ANIME_ID,
        new Date(NOW.getTime() - 31 * DAY_MS),
      );

      expect(await purgeStaleCastPages(prisma, NOW)).toBe(1);

      expect(await prisma.anime.count()).toBe(1);
    });
  });
});
