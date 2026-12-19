import { createHash } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import {
  type ApiError,
  type ChangePasswordResponse,
  isChangePasswordResponse,
} from '@otakuleague/shared-types';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { InternalKeySettings } from '../common/internal-key.guard';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  createTestApp,
  FixedClock,
  SequentialRandom,
} from '../testing/test-app';
import { truncateAllTables } from '../testing/test-database';
import { Argon2id, type Argon2idInput } from './argon2id';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import { type AuthEmail, EmailSender } from './email-sender';
import {
  PASSWORD_CHANGE_LIMITED_MESSAGE,
  WRONG_PASSWORD_MESSAGE,
} from './me.controller';
import { PasswordHasher } from './password-hasher';
import { SESSION_REQUIRED_MESSAGE } from './session.guard';
import { SessionService } from './session.service';
import { hashSessionToken } from './session-rules';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const DAY = 86_400_000;
// Obvious fakes: 64-char keys, documentation IPs (RFC 5737), 43-char session tokens, example.test.
const FAKE_KEY = 'fake-internal-api-key-'.padEnd(64, '0');
const FAKE_PREVIEW_KEY = 'fake-preview-api-key-'.padEnd(64, '0');
const IP = '203.0.113.7';
const CURRENT = 'fake current password 1';
const NEW = 'fake new password 2';
const MEMBER1 = 'member1@example.test';
const UNAUTHORIZED = {
  error: { code: 'UNAUTHORIZED', message: SESSION_REQUIRED_MESSAGE },
};
const WRONG = {
  error: { code: 'WRONG_PASSWORD', message: WRONG_PASSWORD_MESSAGE },
};
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);
/** Variant a: never one of SequentialRandom's ids (variant 8). */
const id = (n: number, prefix = '0'): string =>
  `${prefix.repeat(8)}-0000-4000-a000-${String(n).padStart(12, '0')}`;
const tokenOf = (n: number, session = 0): string =>
  `fake-session-${n}-${session}-`.padEnd(43, 'A');

/** Fast stand-in (Node 22 has no crypto.argon2) that counts derivations; `hold` gates them all. */
class GatedArgon2id extends Argon2id {
  derives = 0;
  private gate: Promise<void> | null = null;
  private openGate: () => void = () => undefined;

  hold(): () => void {
    this.gate = new Promise<void>((resolve) => {
      this.openGate = resolve;
    });
    return () => this.reset();
  }

  reset(): void {
    this.gate = null;
    this.openGate();
    this.derives = 0;
  }

  async derive(input: Argon2idInput): Promise<Buffer> {
    this.derives += 1;
    if (this.gate !== null) await this.gate;
    return createHash('shake256', { outputLength: input.tagLength })
      .update(input.password)
      .update(input.salt)
      .digest();
  }
}

class RecordingEmailSender extends EmailSender {
  readonly sent: AuthEmail[] = [];
  canSend(): boolean {
    return true;
  }
  send(email: AuthEmail): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

const argon2 = new GatedArgon2id();
const mail = new RecordingEmailSender();

describe('POST /me/password (ADR 0015 Addendum Settings)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  /** CURRENT's hash, made once: seeding never runs a hash, so tests count only their own. */
  let currentHash: string;

  const web = (token: string | null, ip = IP): Record<string, string> => ({
    'X-Internal-Api-Key': FAKE_KEY,
    'X-Client-Ip': ip,
    ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
  });
  const change = (headers: Record<string, string>, body: object) =>
    request(app.getHttpServer()).post('/me/password').set(headers).send(body);
  const me = (token: string) =>
    request(app.getHttpServer())
      .get('/me')
      .set({
        'X-Internal-Api-Key': FAKE_KEY,
        Authorization: `Bearer ${token}`,
      });

  /** A confirmed member at epoch 3 holding CURRENT, with `sessions` live sessions. */
  async function seedMember(n: number, sessions = 2): Promise<string> {
    const userId = id(n);
    await prisma.user.create({
      data: {
        id: userId,
        email: `member${n}@example.test`,
        username: `Member${n}`,
        usernameKey: `member${n}`,
        passwordHash: currentHash,
        emailVerifiedAt: at(-DAY),
        sessionEpoch: 3,
        createdAt: at(-2 * DAY),
        updatedAt: at(-2 * DAY),
        sessions: {
          create: Array.from({ length: sessions }, (_, s) => ({
            id: id(n * 10 + s, '1'),
            tokenHash: hashSessionToken(tokenOf(n, s)),
            sessionEpoch: 3,
            createdAt: at(-DAY),
            expiresAt: at(20 * DAY),
          })),
        },
      },
    });
    return userId;
  }

  async function snapshot(userId: string) {
    return {
      user: await prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      sessions: await prisma.session.findMany({
        where: { userId },
        orderBy: { id: 'asc' },
      }),
    };
  }

  async function changedMails(): Promise<AuthEmail[]> {
    await app.get(AuthEmailDispatcher).settle();
    return mail.sent.filter((sent) => sent.kind === 'password_changed');
  }

  async function waitFor(done: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 300 && !done(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!done()) throw new Error('Timed out waiting for the hashes');
  }

  beforeAll(async () => {
    app = await createTestApp({
      clock: new FixedClock(NOW),
      random: new SequentialRandom(),
      overrides: [
        {
          provide: InternalKeySettings,
          useValue: {
            get: () => ({
              kind: 'enforced',
              acceptedKeys: [FAKE_KEY],
              previewKey: FAKE_PREVIEW_KEY,
            }),
          },
        },
        { provide: EmailSender, useValue: mail },
        { provide: Argon2id, useValue: argon2 },
      ],
    });
    prisma = app.get(PrismaService);
    currentHash = await app.get(PasswordHasher).hash(CURRENT);
  });

  beforeEach(async () => {
    await app.get(AuthEmailDispatcher).settle();
    await truncateAllTables(prisma);
    mail.sent.splice(0);
    argon2.reset();
  });

  afterEach(() => {
    argon2.reset();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('changes the password with one verify and one hash, ends every other session, issues one at epoch + 1 and mails once; nothing logged', async () => {
    const userId = await seedMember(1);
    await seedMember(2, 1);
    const before = await snapshot(userId);
    const logged = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );

    const response = await change(web(tokenOf(1)), {
      currentPassword: CURRENT,
      newPassword: NEW,
    }).expect(200);

    expect(isChangePasswordResponse(response.body)).toBe(true);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(argon2.derives).toBe(2);
    const issued = (response.body as ChangePasswordResponse).sessionToken;
    await me(issued).expect(200);
    await me(tokenOf(1)).expect(401, UNAUTHORIZED);
    await me(tokenOf(1, 1)).expect(401, UNAUTHORIZED);
    await me(tokenOf(2)).expect(200);
    const after = await snapshot(userId);
    expect(after.user.sessionEpoch).toBe(before.user.sessionEpoch + 1);
    expect(after.sessions.map((s) => s.sessionEpoch)).toEqual([4]);
    const hasher = app.get(PasswordHasher);
    expect(await hasher.verify(NEW, after.user.passwordHash)).toBe('match');
    expect(await hasher.verify(CURRENT, after.user.passwordHash)).toBe(
      'mismatch',
    );
    expect(await changedMails()).toEqual([
      { kind: 'password_changed', to: MEMBER1 },
    ]);
    const calls = JSON.stringify(logged.map((spy) => spy.mock.calls));
    for (const secret of [CURRENT, NEW, issued, tokenOf(1), MEMBER1]) {
      expect(calls).not.toContain(secret);
    }
  });

  it('answers a wrong current password 400 WRONG_PASSWORD with nothing written; the 6th attempt, from any IP and even right, is 429 with no hash', async () => {
    const userId = await seedMember(1);
    const before = await snapshot(userId);

    for (let n = 0; n < 5; n += 1) {
      await change(web(tokenOf(1)), {
        currentPassword: `fake wrong password ${n}`,
        newPassword: NEW,
      }).expect(400, WRONG);
    }
    expect(argon2.derives).toBe(5);
    expect(await snapshot(userId)).toEqual(before);
    const refused = await change(web(tokenOf(1, 1), '198.51.100.9'), {
      currentPassword: CURRENT,
      newPassword: NEW,
    }).expect(429);

    expect(refused.body).toEqual({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: PASSWORD_CHANGE_LIMITED_MESSAGE,
      },
    });
    expect(refused.headers['retry-after']).toBe('900');
    expect(argon2.derives).toBe(5);
    expect(await snapshot(userId)).toEqual(before);
    expect(await changedMails()).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a new password of 7 characters', { newPassword: 'fake12!' }],
    ['a common new password', { newPassword: 'password1' }],
    ['a missing current password', { currentPassword: undefined }],
    ['a userId field (the member comes from the session)', { userId: id(2) }],
  ])(
    'answers 400 VALIDATION_FAILED to %s: nothing counted, hashed or written',
    async (_, fields) => {
      const userId = await seedMember(1);
      const before = await snapshot(userId);

      const response = await change(web(tokenOf(1)), {
        currentPassword: CURRENT,
        newPassword: NEW,
        ...fields,
      }).expect(400);

      expect((response.body as ApiError).error.code).toBe('VALIDATION_FAILED');
      expect(response.text).not.toContain(CURRENT);
      expect(await prisma.authRateLimit.count()).toBe(0);
      expect(argon2.derives).toBe(0);
      expect(await snapshot(userId)).toEqual(before);
    },
  );

  it.each<[string, (userId: string) => Promise<unknown>, string | null]>([
    ['no Authorization header', () => Promise.resolve(), null],
    ['an unknown token', () => Promise.resolve(), tokenOf(9)],
    [
      'an expired session',
      (userId) =>
        prisma.session.updateMany({
          where: { userId },
          data: { expiresAt: NOW },
        }),
      tokenOf(1),
    ],
    [
      'a session of an older epoch',
      (userId) =>
        prisma.user.update({
          where: { id: userId },
          data: { sessionEpoch: 4 },
        }),
      tokenOf(1),
    ],
  ])('answers %s 401 before any counter or hash', async (_, alter, token) => {
    const userId = await seedMember(1);
    await alter(userId);

    await change(web(token), {
      currentPassword: CURRENT,
      newPassword: NEW,
    }).expect(401, UNAUTHORIZED);

    expect(await prisma.authRateLimit.count()).toBe(0);
    expect(argon2.derives).toBe(0);
  });

  it.each<[string, Record<string, string>, number, string]>([
    ['no X-Client-Ip', { 'X-Internal-Api-Key': FAKE_KEY }, 400, 'BAD_REQUEST'],
    ['no internal key', { 'X-Client-Ip': IP }, 403, 'INTERNAL_KEY_REQUIRED'],
    [
      'the preview key',
      { 'X-Internal-Api-Key': FAKE_PREVIEW_KEY, 'X-Client-Ip': IP },
      403,
      'INTERNAL_KEY_REQUIRED',
    ],
  ])(
    'answers %s with %i, before any counter or hash',
    async (_, headers, status, code) => {
      await seedMember(1);

      const response = await change(
        { ...headers, Authorization: `Bearer ${tokenOf(1)}` },
        { currentPassword: CURRENT, newPassword: NEW },
      ).expect(status);

      expect((response.body as ApiError).error.code).toBe(code);
      expect(await prisma.authRateLimit.count()).toBe(0);
      expect(argon2.derives).toBe(0);
    },
  );

  it.each(['sign out everywhere', 'a password reset'] as const)(
    'answers 401 when %s commits while the passwords are hashed: its hash and epoch stand, no new session, no mail',
    async (racer) => {
      const userId = await seedMember(1);
      const hashed = vi.spyOn(app.get(PasswordHasher), 'hash');
      const release = argon2.hold();
      const racing = change(web(tokenOf(1)), {
        currentPassword: CURRENT,
        newPassword: NEW,
      }).then((response) => response);
      // The current password's verify is held: the pre-check already read epoch 3 and passed.
      await waitFor(() => argon2.derives === 1);
      if (racer === 'sign out everywhere') {
        await request(app.getHttpServer())
          .post('/auth/sign-out-everywhere')
          .set(web(tokenOf(1, 1)))
          .expect(204);
      } else {
        // What reset confirm writes: a new hash and revokeAll, in one transaction.
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: userId },
            data: { passwordHash: '$argon2id$fake-reset-hash' },
          });
          await app.get(SessionService).revokeAll(userId, tx);
        });
      }
      const raced = await snapshot(userId);
      expect(hashed).not.toHaveBeenCalled();
      const transaction = vi.spyOn(prisma, '$transaction');
      release();

      await expect(racing).resolves.toMatchObject({
        status: 401,
        body: UNAUTHORIZED,
      });
      // The new password was hashed (release zeroed the count) and the transaction ran: the 401
      // is its session_epoch clause, not the guard or the pre-check.
      expect(hashed).toHaveBeenCalledOnce();
      expect(argon2.derives).toBe(1);
      expect(transaction).toHaveBeenCalledOnce();
      expect(await snapshot(userId)).toEqual(raced);
      expect(raced.sessions).toEqual([]);
      expect(await changedMails()).toEqual([]);
    },
  );

  it('lets one of two parallel changes win: one 200, one 401, epoch + 1, one session, the winner hash stored', async () => {
    const userId = await seedMember(1);
    const passwords = ['fake racing password 1', 'fake racing password 2'];
    const hashed = vi.spyOn(app.get(PasswordHasher), 'hash');
    const release = argon2.hold();

    const racing = passwords.map((newPassword, s) =>
      change(web(tokenOf(1, s)), {
        currentPassword: CURRENT,
        newPassword,
      }).then((response) => response),
    );
    // Both verifies hold a slot: both read epoch 3 before either transaction.
    await waitFor(() => argon2.derives === 2);
    expect(hashed).not.toHaveBeenCalled();
    const transaction = vi.spyOn(prisma, '$transaction');
    release();
    const statuses = (await Promise.all(racing)).map((r) => r.status);

    // Both hashed and both reached the transaction: its epoch clause decided the race.
    expect(hashed).toHaveBeenCalledTimes(2);
    expect(argon2.derives).toBe(2);
    expect(transaction).toHaveBeenCalledTimes(2);
    expect([...statuses].sort((a, b) => a - b)).toEqual([200, 401]);
    const { user, sessions } = await snapshot(userId);
    expect(user.sessionEpoch).toBe(4);
    expect(sessions).toHaveLength(1);
    const winner = passwords[statuses.indexOf(200)] ?? '';
    expect(
      await app.get(PasswordHasher).verify(winner, user.passwordHash),
    ).toBe('match');
    expect(await changedMails()).toHaveLength(1);
  });

  it('answers 429 AUTH_BUSY with Retry-After 1 to the 11th current-password check past 2 running and 8 waiting: that account untouched, its session still works', async () => {
    const members = Array.from({ length: 11 }, (_, n) => n + 1);
    const ids = await Promise.all(members.map((n) => seedMember(n, 1)));
    const before = await Promise.all(ids.map((userId) => snapshot(userId)));
    const verified = vi.spyOn(app.get(PasswordHasher), 'verify');
    const release = argon2.hold();

    const racing = members.map((n) =>
      change(web(tokenOf(n)), {
        currentPassword: CURRENT,
        newPassword: NEW,
      }).then((response) => response),
    );
    await waitFor(
      () => verified.mock.calls.length >= members.length && argon2.derives >= 2,
    );
    release();
    const responses = await Promise.all(racing);

    const busy = responses.findIndex((r) => r.status === 429);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(1);
    expect((responses[busy]?.body as ApiError).error.code).toBe('AUTH_BUSY');
    expect(responses[busy]?.headers['retry-after']).toBe('1');
    expect(responses.filter((r) => r.status === 200)).toHaveLength(10);
    expect(await snapshot(ids[busy] ?? '')).toEqual(before[busy]);
    await me(tokenOf(busy + 1)).expect(200);
  });

  it('rolls everything back when the new session fails inside the transaction: 503, old hash, epoch and sessions kept, no mail', async () => {
    const userId = await seedMember(1);
    const before = await snapshot(userId);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(app.get(SessionService), 'create').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fake: database unreachable', {
        code: 'P1001',
        clientVersion: 'test',
      }),
    );

    const response = await change(web(tokenOf(1)), {
      currentPassword: CURRENT,
      newPassword: NEW,
    });

    expect(response.status).toBe(503);
    expect((response.body as ApiError).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(response.text).not.toContain(NEW);
    expect(await snapshot(userId)).toEqual(before);
    expect(await changedMails()).toEqual([]);
    await me(tokenOf(1)).expect(200);
  });
});
