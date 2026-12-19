import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  IDENTIFIER_MAX,
  isAnimeFranchise,
  isAnimeListPage,
  isApiError,
  isChangePasswordResponse,
  isEmailVerificationConfirmResponse,
  isEmailVerificationResendResponse,
  isHealthResponse,
  isMeResponse,
  isSessionToken,
  isSignInResponse,
  isSignUpResponse,
  isUserProfile,
  BIO_MAX,
  PASSWORD_RAW_MAX,
} from '@otakuleague/shared-types';

// Shapes that no guard may accept, whatever it checks.
const NOT_OBJECTS: readonly unknown[] = [
  null,
  undefined,
  'error',
  42,
  true,
  [],
];

void describe('isApiError', () => {
  void it('accepts an envelope with a known code and a message', () => {
    assert.equal(
      isApiError({ error: { code: 'NOT_FOUND', message: 'Cannot GET /x' } }),
      true,
    );
  });

  void it('accepts every auth error code a sign-in, a sign-up, a confirm or a password change can answer (ADR 0015, 0020)', () => {
    for (const code of [
      'UNAUTHORIZED',
      'AUTH_BUSY',
      'INVALID_CREDENTIALS',
      'WRONG_PASSWORD',
      'USERNAME_TAKEN',
      'SIGN_UP_CLOSED',
      'AUTH_TOKEN_INVALID',
      'TOO_MANY_REQUESTS',
      'SERVICE_UNAVAILABLE',
    ]) {
      assert.equal(isApiError({ error: { code, message: 'x' } }), true, code);
    }
  });

  void it('accepts VALIDATION_FAILED with details, including an empty list', () => {
    const issue = { field: 'studio.name', message: 'must be a string' };

    assert.equal(
      isApiError({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Invalid',
          details: [issue],
        },
      }),
      true,
    );
    assert.equal(
      isApiError({
        error: { code: 'VALIDATION_FAILED', message: 'Invalid', details: [] },
      }),
      true,
    );
  });

  void it('rejects non-objects, null and arrays', () => {
    for (const candidate of NOT_OBJECTS) {
      assert.equal(isApiError(candidate), false, String(candidate));
    }
    assert.equal(isApiError({ error: null }), false);
    assert.equal(isApiError({ error: [] }), false);
  });

  void it('rejects an unknown code, a missing code and a non-string message', () => {
    assert.equal(
      isApiError({ error: { code: 'TEAPOT', message: 'x' } }),
      false,
    );
    assert.equal(isApiError({ error: { message: 'x' } }), false);
    assert.equal(
      isApiError({ error: { code: 'NOT_FOUND', message: 404 } }),
      false,
    );
    assert.equal(isApiError({ error: { code: 'NOT_FOUND' } }), false);
  });

  void it('rejects VALIDATION_FAILED without details or with malformed issues', () => {
    const base = { code: 'VALIDATION_FAILED', message: 'Invalid' };

    assert.equal(isApiError({ error: base }), false);
    assert.equal(isApiError({ error: { ...base, details: 'name' } }), false);
    assert.equal(isApiError({ error: { ...base, details: [null] } }), false);
    assert.equal(
      isApiError({ error: { ...base, details: [{ field: 1, message: 'x' }] } }),
      false,
    );
    assert.equal(
      isApiError({ error: { ...base, details: [{ field: 'name' }] } }),
      false,
    );
  });

  void it('rejects details on any code other than VALIDATION_FAILED', () => {
    assert.equal(
      isApiError({ error: { code: 'NOT_FOUND', message: 'x', details: [] } }),
      false,
    );
  });

  void it('rejects a health body, which is not an envelope', () => {
    assert.equal(
      isApiError({ status: 'error', checks: { database: 'down' } }),
      false,
    );
  });
});

void describe('isHealthResponse', () => {
  void it('accepts the healthy and the database-down bodies', () => {
    assert.equal(
      isHealthResponse({ status: 'ok', checks: { database: 'up' } }),
      true,
    );
    assert.equal(
      isHealthResponse({ status: 'error', checks: { database: 'down' } }),
      true,
    );
  });

  void it('rejects non-objects, null and arrays', () => {
    for (const candidate of NOT_OBJECTS) {
      assert.equal(isHealthResponse(candidate), false, String(candidate));
    }
    assert.equal(isHealthResponse({ status: 'ok', checks: null }), false);
    assert.equal(isHealthResponse({ status: 'ok', checks: ['up'] }), false);
  });

  void it('rejects a status that contradicts the database check', () => {
    assert.equal(
      isHealthResponse({ status: 'ok', checks: { database: 'down' } }),
      false,
    );
    assert.equal(
      isHealthResponse({ status: 'error', checks: { database: 'up' } }),
      false,
    );
  });

  void it('rejects unknown values and wrong field types', () => {
    assert.equal(
      isHealthResponse({ status: 'degraded', checks: { database: 'up' } }),
      false,
    );
    assert.equal(
      isHealthResponse({ status: 'ok', checks: { database: true } }),
      false,
    );
    assert.equal(isHealthResponse({ status: 'ok' }), false);
    assert.equal(
      isHealthResponse({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'x' },
      }),
      false,
    );
  });
});

void describe('isSessionToken', () => {
  void it('accepts 43 base64url characters', () => {
    for (const token of ['A'.repeat(43), `${'aZ09_-'.repeat(7)}x`]) {
      assert.equal(isSessionToken(token), true, token);
    }
  });

  void it('rejects another length, base64 padding or symbols, whitespace and non-strings', () => {
    for (const candidate of [
      ...NOT_OBJECTS,
      '',
      'A'.repeat(42),
      'A'.repeat(44),
      `${'A'.repeat(42)}+`,
      `${'A'.repeat(42)}/`,
      `${'A'.repeat(42)}=`,
      `${'A'.repeat(42)} `,
      ` ${'A'.repeat(42)}`,
      `${'A'.repeat(41)}\r\n`,
      `${'A'.repeat(42)};`,
      { length: 43 },
    ]) {
      assert.equal(isSessionToken(candidate), false, JSON.stringify(candidate));
    }
  });
});

void describe('credential bounds (ADR 0015)', () => {
  void it('pins the raw identifier and password limits both apps check', () => {
    assert.deepEqual([IDENTIFIER_MAX, PASSWORD_RAW_MAX], [254, 1024]);
  });
});

void describe('isSignInResponse', () => {
  const SESSION = {
    sessionToken: `${'aZ09_-'.repeat(7)}x`,
    expiresAt: new Date(Date.UTC(2026, 11, 19, 12)).toISOString(),
  };

  void it('accepts 43 base64url characters and an expiry written by toISOString()', () => {
    assert.equal(isSignInResponse(SESSION), true);
  });

  void it('rejects a token that could not go into a cookie, a bare date, a missing field and non-objects', () => {
    for (const candidate of [
      ...NOT_OBJECTS,
      { ...SESSION, sessionToken: 'A'.repeat(42) },
      { ...SESSION, sessionToken: `${'A'.repeat(42)};` },
      { ...SESSION, sessionToken: `${'A'.repeat(41)}\r\n` },
      { ...SESSION, expiresAt: '2026-12-19' },
      { sessionToken: SESSION.sessionToken },
      { expiresAt: SESSION.expiresAt },
    ]) {
      assert.equal(
        isSignInResponse(candidate),
        false,
        JSON.stringify(candidate),
      );
    }
  });
});

void describe('isChangePasswordResponse', () => {
  const SESSION = {
    sessionToken: `${'aZ09_-'.repeat(7)}x`,
    expiresAt: new Date(Date.UTC(2026, 11, 30, 12)).toISOString(),
  };

  void it("accepts sign-in's shape and refuses what sign-in refuses", () => {
    assert.equal(isChangePasswordResponse(SESSION), true);
    for (const candidate of [
      ...NOT_OBJECTS,
      { ...SESSION, sessionToken: 'A'.repeat(42) },
      { ...SESSION, expiresAt: '2026-12-30' },
      { sessionToken: SESSION.sessionToken },
    ]) {
      assert.equal(isChangePasswordResponse(candidate), false);
    }
  });
});

void describe('isSignUpResponse', () => {
  const BINDING = `${'aZ09_-'.repeat(7)}x`;

  void it('accepts an own bindingToken of 43 base64url characters, other keys ignored', () => {
    for (const body of [
      { bindingToken: BINDING },
      { bindingToken: BINDING, extra: 1 },
    ]) {
      assert.equal(isSignUpResponse(body), true, JSON.stringify(body));
    }
  });

  void it('rejects another length or symbol, a non-string, a missing or inherited key and non-objects', () => {
    for (const candidate of [
      ...NOT_OBJECTS,
      {},
      { bindingToken: 'A'.repeat(42) },
      { bindingToken: 'A'.repeat(44) },
      { bindingToken: `${'A'.repeat(42)}=` },
      { bindingToken: `${'A'.repeat(41)}\r\n` },
      { bindingToken: 43 },
      { bindingToken: [BINDING] },
      { bindingtoken: BINDING },
      Object.create({ bindingToken: BINDING }) as unknown,
    ]) {
      assert.equal(
        isSignUpResponse(candidate),
        false,
        JSON.stringify(candidate),
      );
    }
  });
});

void describe('isMeResponse', () => {
  const ME = { id: 'u1', username: 'Frieren_99' };
  const named = (username: unknown) => ({ ...ME, username });

  void it('accepts a non-empty id and a username of 3 to 20 letters, digits or "_"', () => {
    for (const username of ['abc', 'Frieren_99', 'x'.repeat(20)]) {
      assert.equal(isMeResponse(named(username)), true, username);
    }
  });

  void it('rejects an empty or missing id, a username sign-up would refuse, and non-objects', () => {
    const refusedNames = [
      'ab',
      'x'.repeat(21),
      'a b',
      'a@b.c',
      '<b>',
      'é_é',
      'abc\n',
      7,
    ];
    for (const candidate of [
      ...NOT_OBJECTS,
      { ...ME, id: '' },
      { ...ME, id: 42 },
      { username: ME.username },
      { id: ME.id },
      ...refusedNames.map(named),
    ]) {
      assert.equal(isMeResponse(candidate), false, JSON.stringify(candidate));
    }
  });
});

void describe('isEmailVerificationConfirmResponse', () => {
  const SESSION = {
    sessionToken: 'A'.repeat(43),
    expiresAt: '2026-12-19T12:00:00.000Z',
  };

  void it('accepts the three outcomes, a session only on verified', () => {
    for (const body of [
      { outcome: 'verified', session: SESSION },
      { outcome: 'verified', session: null },
      { outcome: 'already_verified' },
      { outcome: 'confirmation_required' },
    ]) {
      assert.equal(
        isEmailVerificationConfirmResponse(body),
        true,
        JSON.stringify(body),
      );
    }
  });

  void it('rejects non-objects, an unknown outcome and a missing session on verified', () => {
    for (const candidate of NOT_OBJECTS) {
      assert.equal(
        isEmailVerificationConfirmResponse(candidate),
        false,
        String(candidate),
      );
    }
    for (const body of [
      {},
      { outcome: 'signed_in', session: SESSION },
      { outcome: 'VERIFIED', session: null },
      { outcome: 'verified' },
      { outcome: 'verified', session: undefined },
    ]) {
      assert.equal(
        isEmailVerificationConfirmResponse(body),
        false,
        JSON.stringify(body),
      );
    }
  });

  void it('rejects a session on already_verified or confirmation_required, even null', () => {
    for (const outcome of ['already_verified', 'confirmation_required']) {
      for (const session of [SESSION, null]) {
        assert.equal(
          isEmailVerificationConfirmResponse({ outcome, session }),
          false,
          `${outcome} ${JSON.stringify(session)}`,
        );
      }
    }
  });

  void it('rejects a session token that could not go into a cookie, or a bad expiry', () => {
    for (const session of [
      { ...SESSION, sessionToken: 'A'.repeat(42) },
      { ...SESSION, sessionToken: `${'A'.repeat(42)};` },
      { ...SESSION, sessionToken: `${'A'.repeat(41)}\r\n` },
      { ...SESSION, sessionToken: 43 },
      { ...SESSION, expiresAt: 'tomorrow' },
      { ...SESSION, expiresAt: '2026' },
      { ...SESSION, expiresAt: '2026-12-19' },
      { ...SESSION, expiresAt: '2026-12-19T12:00:00Z' },
      { ...SESSION, expiresAt: '2026-12-19T13:00:00.000+01:00' },
      { ...SESSION, expiresAt: 1 },
      { sessionToken: SESSION.sessionToken },
      [],
    ]) {
      assert.equal(
        isEmailVerificationConfirmResponse({ outcome: 'verified', session }),
        false,
        JSON.stringify(session),
      );
    }
  });

  void it('rejects an error envelope', () => {
    assert.equal(
      isEmailVerificationConfirmResponse({
        error: { code: 'AUTH_TOKEN_INVALID', message: 'x' },
      }),
      false,
    );
  });
});

void describe('isEmailVerificationResendResponse', () => {
  void it('accepts the empty object, other keys ignored', () => {
    for (const body of [{}, { extra: 1 }, Object.create(null) as unknown]) {
      assert.equal(isEmailVerificationResendResponse(body), true);
    }
  });

  void it('rejects non-objects, arrays included', () => {
    for (const candidate of [...NOT_OBJECTS, [{}]]) {
      assert.equal(
        isEmailVerificationResendResponse(candidate),
        false,
        String(candidate),
      );
    }
  });
});

void describe('isAnimeFranchise', () => {
  const season = {
    anilistId: 16498,
    slug: null,
    label: 'Season 1',
    isCurrent: true,
    status: 'FINISHED',
    startDate: { year: 2013, month: null, day: null },
  };
  const franchise = { state: 'complete', mainLine: [season], related: [] };

  void it('accepts a franchise, with or without seasons, slug or start date', () => {
    assert.equal(isAnimeFranchise(franchise), true);
    assert.equal(isAnimeFranchise({ ...franchise, mainLine: [] }), true);
    assert.equal(
      isAnimeFranchise({
        ...franchise,
        mainLine: [{ ...season, slug: 'aot', startDate: null, status: null }],
      }),
      true,
    );
  });

  void it('accepts an absent or boolean imported, rejects any other value', () => {
    for (const imported of [undefined, true, false]) {
      assert.equal(
        isAnimeFranchise({ ...franchise, mainLine: [{ ...season, imported }] }),
        true,
        String(imported),
      );
    }
    for (const imported of ['yes', 1, null]) {
      assert.equal(
        isAnimeFranchise({ ...franchise, mainLine: [{ ...season, imported }] }),
        false,
        String(imported),
      );
    }
  });

  void it('validates each related entry like a main-line entry', () => {
    const relatedEntry = { anilistId: 7, slug: 'spin-off', imported: false };
    assert.equal(
      isAnimeFranchise({
        ...franchise,
        related: [{ group: 'spin_off', entries: [relatedEntry], total: 1 }],
      }),
      true,
    );
    for (const bad of [
      { ...relatedEntry, anilistId: '7' },
      { ...relatedEntry, slug: 7 },
      { ...relatedEntry, imported: 'yes' },
    ]) {
      assert.equal(
        isAnimeFranchise({
          ...franchise,
          related: [{ group: 'spin_off', entries: [bad], total: 1 }],
        }),
        false,
        JSON.stringify(bad),
      );
    }
  });

  void it('rejects an unknown state, a malformed season or missing lists', () => {
    for (const value of [
      ...NOT_OBJECTS,
      { ...franchise, state: 'done' },
      { ...franchise, mainLine: [{ ...season, anilistId: '16498' }] },
      { ...franchise, mainLine: [{ ...season, isCurrent: 'yes' }] },
      { ...franchise, mainLine: [{ ...season, status: 'AIRING' }] },
      { ...franchise, mainLine: [{ ...season, startDate: {} }] },
      { state: 'complete', related: [] },
      { state: 'complete', mainLine: [] },
    ]) {
      assert.equal(isAnimeFranchise(value), false, JSON.stringify(value));
    }
  });
});

void describe('isAnimeListPage', () => {
  const entry = {
    anilistId: 16498,
    slug: 'attack-on-titan',
    titleEnglish: 'Attack on Titan',
    titleRomaji: 'Shingeki no Kyojin',
    coverImageUrl: 'https://s4.anilist.co/cover.jpg',
  };
  const page = {
    kind: 'top',
    season: null,
    entries: [entry],
    nextCursor: null,
    freshness: 'fresh',
    fetchedAt: '2026-11-13T00:00:00.000Z',
  };

  void it('accepts a page, empty or with unclaimed slugs, missing titles and covers', () => {
    assert.equal(isAnimeListPage(page), true);
    assert.equal(
      isAnimeListPage({ ...page, entries: [], nextCursor: 'c' }),
      true,
    );
    assert.equal(
      isAnimeListPage({
        ...page,
        entries: [
          {
            ...entry,
            slug: null,
            titleEnglish: null,
            titleRomaji: null,
            coverImageUrl: null,
          },
        ],
      }),
      true,
    );
  });

  void it('accepts an absent or boolean imported, rejects any other value', () => {
    for (const imported of [undefined, true, false]) {
      assert.equal(
        isAnimeListPage({ ...page, entries: [{ ...entry, imported }] }),
        true,
        String(imported),
      );
    }
    for (const imported of ['yes', 1, null]) {
      assert.equal(
        isAnimeListPage({ ...page, entries: [{ ...entry, imported }] }),
        false,
        String(imported),
      );
    }
  });

  void it('rejects an unknown kind, a bad id or slug, too many entries or a missing list', () => {
    for (const value of [
      ...NOT_OBJECTS,
      { ...page, kind: 'popular' },
      { ...page, entries: [{ ...entry, anilistId: '16498' }] },
      { ...page, entries: [{ ...entry, anilistId: 0 }] },
      { ...page, entries: [{ ...entry, anilistId: 2 ** 53 }] },
      { ...page, entries: [{ ...entry, slug: 7 }] },
      { ...page, entries: [{ ...entry, slug: '../admin' }] },
      { ...page, entries: [{ ...entry, slug: 'Attack-On-Titan' }] },
      { ...page, entries: Array.from({ length: 51 }, () => entry) },
      { ...page, entries: [{ ...entry, titleEnglish: undefined }] },
      { ...page, nextCursor: 3 },
      { ...page, entries: undefined },
    ]) {
      assert.equal(isAnimeListPage(value), false, JSON.stringify(value));
    }
  });
});

void describe('isUserProfile', () => {
  const section = { state: 'not_available' };
  const header = {
    username: 'Frieren',
    avatar: { kind: 'initials', hue: 200 },
    joinedOn: '2026-11-30',
    xp: section,
    seasonRank: section,
  };
  const isPrivate = { ...header, visibility: 'private' };
  const isPublic = {
    ...header,
    visibility: 'public',
    bio: null,
    stats: section,
    favourites: section,
    recentActivity: section,
  };

  void it('accepts a private header and a public profile, with or without a bio', () => {
    assert.equal(isUserProfile(isPrivate), true);
    assert.equal(isUserProfile(isPublic), true);
    assert.equal(isUserProfile({ ...isPublic, bio: 'Hello\nthere' }), true);
  });

  void it('refuses a section state the type does not declare, until slice 4 adds it', () => {
    assert.equal(
      isUserProfile({ ...isPublic, stats: { state: 'ready', total: 3 } }),
      false,
    );
  });

  void it('checks the bio length in code points, and refuses an empty bio', () => {
    assert.equal(
      isUserProfile({ ...isPublic, bio: '\u{1F600}'.repeat(BIO_MAX) }),
      true,
    );
    assert.equal(
      isUserProfile({ ...isPublic, bio: 'a'.repeat(BIO_MAX + 1) }),
      false,
    );
    assert.equal(isUserProfile({ ...isPublic, bio: '' }), false);
  });

  void it('refuses a bad header, a missing public section or an unknown visibility', () => {
    assert.equal(isUserProfile({ ...isPrivate, username: 'kai-to' }), false);
    assert.equal(
      isUserProfile({ ...isPrivate, joinedOn: '2026-13-01' }),
      false,
    );
    assert.equal(
      isUserProfile({ ...isPrivate, avatar: { kind: 'initials', hue: 360 } }),
      false,
    );
    assert.equal(isUserProfile({ ...isPrivate, xp: undefined }), false);
    assert.equal(isUserProfile({ ...isPublic, favourites: undefined }), false);
    assert.equal(isUserProfile({ ...isPrivate, visibility: 'friends' }), false);
  });

  void it('refuses what is not an object', () => {
    for (const value of NOT_OBJECTS) {
      assert.equal(isUserProfile(value), false);
    }
  });
});
