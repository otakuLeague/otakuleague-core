import type { INestApplication } from '@nestjs/common';
import { BIO_MAX, isUserProfile } from '@otakuleague/shared-types';
import request from 'supertest';
import type { App } from 'supertest/types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { createTestApp, FixedClock } from '../testing/test-app';
import { truncateAllTables } from '../testing/test-database';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const JOINED = new Date('2026-11-30T23:30:00.000Z');
const SECTION = { state: 'not_available' };
const NOT_FOUND = {
  error: { code: 'PROFILE_NOT_FOUND', message: 'No member has this username.' },
};

interface SeedOptions {
  readonly id: string;
  readonly username: string;
  readonly visibility?: 'PUBLIC' | 'PRIVATE';
  readonly bio?: string | null;
  readonly verified?: boolean;
  readonly pending?: boolean;
}

async function seed(prisma: PrismaService, options: SeedOptions) {
  await prisma.user.create({
    data: {
      id: options.id,
      email: `${options.username.toLowerCase()}@example.test`,
      username: options.username,
      usernameKey: options.username.toLowerCase(),
      passwordHash: '$argon2id$fake',
      emailVerifiedAt: options.verified === false ? null : JOINED,
      pendingExpiresAt:
        options.pending === true ? new Date(NOW.getTime() + 1000) : null,
      ...(options.visibility === undefined
        ? {}
        : { profileVisibility: options.visibility }),
      bio: options.bio ?? null,
      createdAt: JOINED,
      updatedAt: JOINED,
    },
  });
}

describe('GET /users/:username/profile', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const profile = (username: string) =>
    request(app.getHttpServer()).get(`/users/${username}/profile`);

  beforeAll(async () => {
    app = await createTestApp({ clock: new FixedClock(NOW) });
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await truncateAllTables(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers a verified public profile, in any letter case', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Frieren',
      visibility: 'PUBLIC',
      bio: 'Mage.',
    });

    for (const spelling of ['Frieren', 'frieren', 'FRIEREN']) {
      const response = await profile(spelling).expect(200);

      expect(isUserProfile(response.body)).toBe(true);
      expect(response.body).toEqual({
        visibility: 'public',
        username: 'Frieren',
        avatar: { kind: 'initials', hue: expect.any(Number) as number },
        joinedOn: '2026-11-30',
        xp: SECTION,
        seasonRank: SECTION,
        bio: 'Mage.',
        stats: SECTION,
        favourites: SECTION,
        recentActivity: SECTION,
      });
    }
  });

  it('answers a null bio on a public profile', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Frieren',
      visibility: 'PUBLIC',
    });

    const response = await profile('Frieren').expect(200);

    expect(response.body).toMatchObject({ bio: null });
  });

  it('answers a private profile with the header keys only and no bio', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Fern',
      visibility: 'PRIVATE',
      bio: 'secret',
    });

    const response = await profile('Fern').expect(200);

    expect(Object.keys(response.body as object).sort()).toEqual(
      [
        'avatar',
        'joinedOn',
        'seasonRank',
        'username',
        'visibility',
        'xp',
      ].sort(),
    );
    expect(JSON.stringify(response.body)).not.toContain('secret');
  });

  it('makes a new member private by default', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Stark',
    });

    const response = await profile('Stark').expect(200);

    expect(response.body).toMatchObject({ visibility: 'private' });
  });

  it('never carries the email, the hash or the id', async () => {
    const id = '00000000-0000-4000-8000-0000000000a1';
    await seed(prisma, { id, username: 'Frieren', visibility: 'PUBLIC' });

    const response = await profile('Frieren').expect(200);
    const text = JSON.stringify(response.body);

    expect(text).not.toContain('example.test');
    expect(text).not.toContain('argon2');
    expect(text).not.toContain(id);
  });

  it('answers 404 for an unknown name, a reserved name, an unverified user and a pending sign-up', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Unverified',
      verified: false,
      visibility: 'PUBLIC',
    });
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a2',
      username: 'Pending',
      verified: false,
      pending: true,
      visibility: 'PUBLIC',
    });

    for (const name of ['Nobody', 'admin', 'Unverified', 'Pending']) {
      const response = await profile(name).expect(404);

      expect(response.body).toEqual(NOT_FOUND);
    }
  });

  it('answers 400 VALIDATION_FAILED for a malformed username', async () => {
    for (const name of ['ab', 'a'.repeat(21), 'kai-to']) {
      const response = await profile(name).expect(400);

      expect(response.body).toMatchObject({
        error: { code: 'VALIDATION_FAILED' },
      });
    }
  });

  it('lets the database refuse a bio of 301 code points or an empty bio, and keep 300', async () => {
    await seed(prisma, {
      id: '00000000-0000-4000-8000-0000000000a1',
      username: 'Frieren',
    });
    const setBio = (bio: string) =>
      prisma.user.update({
        where: { usernameKey: 'frieren' },
        data: { bio },
      });

    await expect(setBio('\u{1F600}'.repeat(BIO_MAX))).resolves.toBeDefined();
    await expect(setBio('\u{1F600}'.repeat(BIO_MAX + 1))).rejects.toThrow();
    await expect(setBio('')).rejects.toThrow();
  });
});
