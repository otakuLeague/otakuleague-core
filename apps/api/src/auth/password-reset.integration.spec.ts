import { createHash } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import type { ApiError, SignInResponse } from '@otakuleague/shared-types';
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
import { visitorKeyFromClientIp } from '../common/api-caller';
import { Clock } from '../common/clock-and-random.module';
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
import { AuthCleanupService } from './auth-cleanup.service';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import {
  clientIpKey,
  type PerIpRoute,
  perIpHits,
} from './auth-rate-limit-rules';
import { AuthSecrets } from './auth-secrets';
import { type AuthEmail, EmailSender } from './email-sender';
import { PasswordHasher } from './password-hasher';
import {
  RESET_REQUEST_LIMITED_MESSAGE,
  RESET_TOKEN_INVALID_MESSAGE,
  RESET_TOKEN_LIMITED_MESSAGE,
} from './password-reset.controller';
import { SESSION_REQUIRED_MESSAGE } from './session.guard';
import { SessionService } from './session.service';
import { hashAuthToken } from './sign-up-rules';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Obvious fakes: a key of 64 characters, documentation IPs (RFC 5737, RFC 3849), example.test.
const FAKE_KEY = 'fake-internal-api-key-'.padEnd(64, '0');
const FAKE_PREVIEW_KEY = 'fake-preview-api-key-'.padEnd(64, '0');
const IP = '203.0.113.7';
const OTHER_IP = '198.51.100.9';
const WEB = { 'X-Internal-Api-Key': FAKE_KEY, 'X-Client-Ip': IP };
const MEMBER1 = 'member1@example.test';
const LIMITED = {
  error: { code: 'TOO_MANY_REQUESTS', message: RESET_REQUEST_LIMITED_MESSAGE },
};
const TOKEN_INVALID = {
  error: { code: 'AUTH_TOKEN_INVALID', message: RESET_TOKEN_INVALID_MESSAGE },
};
const TOKEN_LIMITED = {
  error: { code: 'TOO_MANY_REQUESTS', message: RESET_TOKEN_LIMITED_MESSAGE },
};
const UNKNOWN_TOKEN = 'fake-unknown-reset-token-'.padEnd(43, 'A');

const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);
/** Outside SequentialRandom's ids (variant 8), so a seeded row never collides with a new one. */
const id = (n: number): string =>
  `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const hex = (value: Uint8Array | null): string | null =>
  value === null ? null : Buffer.from(value).toString('hex');

class MovableClock extends Clock {
  offsetMs = 0;

  now(): Date {
    return at(this.offsetMs);
  }
}

/**
 * Keeps every mail: the test reads the token from the member's mailbox; `open` is canSend(),
 * `failing` a provider error (recorded first, then rejected with the address in the reason).
 */
class RecordingEmailSender extends EmailSender {
  readonly sent: AuthEmail[] = [];
  open = true;
  failing = false;

  canSend(): boolean {
    return this.open;
  }

  send(email: AuthEmail): Promise<void> {
    this.sent.push(email);
    return this.failing
      ? Promise.reject(new Error(`fake send failure for ${email.to}`))
      : Promise.resolve();
  }
}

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

  /** Reopens the gate and zeroes the count, so a failed test never leaks a held gate. */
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

const clock = new MovableClock();
const mail = new RecordingEmailSender();
const argon2 = new GatedArgon2id();

/** A 64-char local part and labels of at most 63 chars: only the total length can refuse it. */
const addressOfLength = (total: number): string => {
  const domainLength = total - 65;
  const labels = [
    'b'.repeat(63),
    'c'.repeat(63),
    'd'.repeat(domainLength - 63 - 63 - 2 - 5),
    'test',
  ];
  return `${'a'.repeat(64)}@${labels.join('.')}`;
};

describe('POST /auth/password-reset (ADR 0021)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dispatcher: AuthEmailDispatcher;

  const from = (ip: string): Record<string, string> => ({
    ...WEB,
    'X-Client-Ip': ip,
  });
  const resetRequest = (body: object, headers: Record<string, string> = WEB) =>
    request(app.getHttpServer())
      .post('/auth/password-reset/request')
      .set(headers)
      .send(body);

  const resetCheck = (body: object, headers: Record<string, string> = WEB) =>
    request(app.getHttpServer())
      .post('/auth/password-reset/check')
      .set(headers)
      .send(body);

  const resetConfirm = (body: object, headers: Record<string, string> = WEB) =>
    request(app.getHttpServer())
      .post('/auth/password-reset/confirm')
      .set(headers)
      .send(body);

  /** Everything a caller sees, minus the per-request date and request id. */
  const answer = (response: request.Response) => ({
    status: response.status,
    text: response.text,
    headers: Object.fromEntries(
      Object.entries(response.headers).filter(
        ([name]) => name !== 'date' && name !== 'x-request-id',
      ),
    ),
  });

  async function mails(): Promise<AuthEmail[]> {
    await dispatcher.settle();
    return [...mail.sent];
  }

  /** Gate b: the "your password was changed" mails, after every send settled. */
  async function changedMails(): Promise<AuthEmail[]> {
    return (await mails()).filter((sent) => sent.kind === 'password_changed');
  }

  async function lastResetToken(): Promise<string> {
    const last = (await mails()).at(-1);
    if (last?.kind !== 'password_reset') throw new Error('No reset email');
    return last.token;
  }

  /** Token rows with hex hashes: Prisma reads bytes as a Uint8Array, hashAuthToken gives a Buffer. */
  async function tokenRows(where: Prisma.AuthTokenWhereInput = {}) {
    const rows = await prisma.authToken.findMany({
      where,
      orderBy: { purpose: 'asc' },
    });
    return rows.map((row) => ({
      ...row,
      tokenHash: hex(row.tokenHash),
      bindingHash: hex(row.bindingHash),
    }));
  }

  /** Confirmed unless a pending state is given (unverified, with that deadline). */
  async function seedAccount(
    n: number,
    pending?: { readonly pendingExpiresAt: Date | null },
  ): Promise<string> {
    const userId = id(n);
    await prisma.user.create({
      data: {
        id: userId,
        email: `member${n}@example.test`,
        username: `Member${n}`,
        usernameKey: `member${n}`,
        passwordHash: `$argon2id$fake-hash-${n}`,
        emailVerifiedAt: pending === undefined ? at(-DAY) : null,
        pendingExpiresAt: pending?.pendingExpiresAt ?? null,
        createdAt: at(-2 * DAY),
        updatedAt: at(-2 * DAY),
      },
    });
    return userId;
  }

  async function seedToken(
    token: string,
    userId: string,
    row: {
      readonly purpose: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';
      readonly usedAt?: Date;
      readonly createdAt?: Date;
    },
  ): Promise<void> {
    await prisma.authToken.create({
      data: {
        tokenHash: hashAuthToken(token),
        purpose: row.purpose,
        userId,
        createdAt: row.createdAt ?? at(-HOUR),
        expiresAt: at(HOUR / 2),
        usedAt: row.usedAt ?? null,
      },
    });
  }

  async function issuedToken(): Promise<string> {
    await resetRequest({ email: MEMBER1 }).expect(202, {});
    return lastResetToken();
  }

  /** A route's counter for IP, so a test sees exactly what that route wrote. */
  async function ipCounter(route: PerIpRoute) {
    const ip = clientIpKey(visitorKeyFromClientIp(IP));
    if (ip === null) throw new Error(`${IP} is a client IP`);
    const [hit] = perIpHits(app.get(AuthSecrets).hmacKey(), route, ip);
    return prisma.authRateLimit.findUnique({
      where: { key: Uint8Array.from(hit.key) },
    });
  }

  /** The counter check and confirm share. */
  const tokenCounter = () => ipCounter('password-reset-token');

  async function snapshot(userId: string) {
    return {
      user: await prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      tokens: await tokenRows({ userId }),
    };
  }

  beforeAll(async () => {
    app = await createTestApp({
      clock,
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
    dispatcher = app.get(AuthEmailDispatcher);
  });

  beforeEach(async () => {
    await dispatcher.settle();
    await truncateAllTables(prisma);
    clock.offsetMs = 0;
    mail.open = true;
    mail.failing = false;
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

  it('mails a confirmed account one reset token: SHA-256 stored, 1 h exactly, no username, no warning or error', async () => {
    const userId = await seedAccount(1);
    const before = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const logged = (['warn', 'error'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );

    const response = await resetRequest({ email: '  MEMBER1@Example.TEST ' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({});
    expect(response.headers['cache-control']).toBe('no-store');
    const token = await lastResetToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail.sent).toEqual([{ kind: 'password_reset', to: MEMBER1, token }]);
    expect(await tokenRows()).toEqual([
      {
        tokenHash: hex(hashAuthToken(token)),
        purpose: 'PASSWORD_RESET',
        userId,
        bindingHash: null,
        createdAt: NOW,
        expiresAt: at(3_600_000),
        usedAt: null,
      },
    ]);
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    ).toEqual(before);
    expect(await prisma.authRateLimit.count()).toBe(1);
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  it.each<[string, (n: number) => Promise<string | null>]>([
    ['an unknown address', () => Promise.resolve(null)],
    [
      'an unconfirmed pending account with a verification token',
      async (n) => {
        const userId = await seedAccount(n, { pendingExpiresAt: at(DAY) });
        await seedToken('fake-verification-token', userId, {
          purpose: 'EMAIL_VERIFICATION',
        });
        return userId;
      },
    ],
    [
      'an unconfirmed account with no deadline',
      (n) => seedAccount(n, { pendingExpiresAt: null }),
    ],
    [
      'a stale pending account (deadline passed)',
      (n) => seedAccount(n, { pendingExpiresAt: at(-MINUTE) }),
    ],
  ])(
    'answers %s exactly like a confirmed one, mails nothing and changes nothing (Decision 7 gate)',
    async (_, seed) => {
      await seedAccount(1);
      const silentId = await seed(2);
      const before = silentId === null ? null : await snapshot(silentId);

      const silent = await resetRequest({ email: 'member2@example.test' });
      const known = await resetRequest({ email: MEMBER1 });

      expect(silent.status).toBe(202);
      expect(answer(silent)).toEqual(answer(known));
      expect((await mails()).map((sent) => sent.to)).toEqual([MEMBER1]);
      expect(
        await prisma.authToken.count({
          where: { purpose: 'PASSWORD_RESET', userId: { not: id(1) } },
        }),
      ).toBe(0);
      if (silentId !== null) expect(await snapshot(silentId)).toEqual(before);
    },
  );

  it('answers a closed sender exactly like an open one, writes no token, but counts the IP', async () => {
    await seedAccount(1);
    mail.open = false;

    const closed = await resetRequest({ email: MEMBER1 });

    expect(await prisma.authToken.count()).toBe(0);
    expect(await mails()).toEqual([]);
    expect(await prisma.authRateLimit.count()).toBe(1);
    mail.open = true;
    const open = await resetRequest({ email: MEMBER1 });
    expect(answer(closed)).toEqual(answer(open));
  });

  it('refuses the 11th request from one IP in an hour, cooled ones counted, no token written; another IP, then the next hour, get 202', async () => {
    await seedAccount(1);
    for (let n = 0; n < 10; n += 1) {
      await resetRequest({ email: MEMBER1 }).expect(202, {});
    }
    // Gate c: requests 2 to 10 were cooled (no mail, the first link kept), yet each was counted.
    const first = await lastResetToken();

    const refused = await resetRequest({ email: MEMBER1 }).expect(429);

    expect(refused.body).toEqual(LIMITED);
    expect(refused.headers['retry-after']).toBe('3600');
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(await mails()).toHaveLength(1);
    expect((await tokenRows()).map((row) => row.tokenHash)).toEqual([
      hex(hashAuthToken(first)),
    ]);
    await resetRequest({ email: MEMBER1 }, from(OTHER_IP)).expect(202, {});
    clock.offsetMs = HOUR;
    await resetRequest({ email: MEMBER1 }).expect(202, {});
    expect(await mails()).toHaveLength(2);
  });

  it('caps one IPv6 /48 at 30 an hour across its /64s; another /48 and an IPv4 still get 202', async () => {
    await seedAccount(1);
    for (const ip of [
      '2001:db8:aa:1::7',
      '2001:db8:aa:2::7',
      '2001:db8:aa:3::7',
    ]) {
      for (let n = 0; n < 10; n += 1) {
        await resetRequest({ email: MEMBER1 }, from(ip)).expect(202, {});
      }
    }

    const refused = await resetRequest(
      { email: MEMBER1 },
      from('2001:db8:aa:4::7'),
    ).expect(429);

    expect(refused.body).toEqual(LIMITED);
    expect(refused.headers['retry-after']).toBe('3600');
    // Gate c: one mail; the 29 cooled requests still spent the /48's count.
    expect(await mails()).toHaveLength(1);
    await resetRequest({ email: MEMBER1 }, from('2001:db8:ab:1::7')).expect(
      202,
      {},
    );
    await resetRequest({ email: MEMBER1 }, from(OTHER_IP)).expect(202, {});
  });

  it('accepts an otherwise valid email of 254 characters', async () => {
    await seedAccount(1);
    const email = addressOfLength(254);
    expect(email).toHaveLength(254);

    await resetRequest({ email }, from(OTHER_IP)).expect(202, {});
  });

  it.each<[string, Record<string, unknown>]>([
    ['a missing email', {}],
    ['a null email', { email: null }],
    ['a malformed email', { email: 'not-an-email' }],
    ['an email of 255 characters', { email: addressOfLength(255) }],
    [
      'a userId field (the account never comes from the body)',
      { email: MEMBER1, userId: id(2) },
    ],
  ])(
    'answers 400 VALIDATION_FAILED to %s, before any counter',
    async (_, body) => {
      await seedAccount(1);

      const response = await resetRequest(body).expect(400);

      expect((response.body as ApiError).error.code).toBe('VALIDATION_FAILED');
      for (const value of Object.values(body)) {
        if (typeof value === 'string')
          expect(response.text).not.toContain(value);
      }
      expect(await prisma.authRateLimit.count()).toBe(0);
      expect(await prisma.authToken.count()).toBe(0);
    },
  );

  it.each<[string, Record<string, string>, number, string]>([
    ['no X-Client-Ip', { 'X-Internal-Api-Key': FAKE_KEY }, 400, 'BAD_REQUEST'],
    ['no internal key', { 'X-Client-Ip': IP }, 403, 'INTERNAL_KEY_REQUIRED'],
    [
      'the preview key',
      { ...WEB, 'X-Internal-Api-Key': FAKE_PREVIEW_KEY },
      403,
      'INTERNAL_KEY_REQUIRED',
    ],
  ])(
    'answers %s with %i, before any counter or mail',
    async (_, headers, status, code) => {
      await seedAccount(1);

      const response = await resetRequest({ email: MEMBER1 }, headers).expect(
        status,
      );

      expect((response.body as ApiError).error.code).toBe(code);
      expect(await prisma.authRateLimit.count()).toBe(0);
      expect(await mails()).toEqual([]);
    },
  );

  it('replaces the older token: one row, only the newest hash, two mails', async () => {
    const userId = await seedAccount(1);
    await resetRequest({ email: MEMBER1 }).expect(202, {});
    const first = await lastResetToken();
    // Past the 15 min cooldown (gate c).
    clock.offsetMs = 16 * MINUTE;

    await resetRequest({ email: MEMBER1 }).expect(202, {});

    const second = await lastResetToken();
    expect(await mails()).toHaveLength(2);
    expect(await tokenRows()).toEqual([
      expect.objectContaining({
        tokenHash: hex(hashAuthToken(second)),
        userId,
        createdAt: at(16 * MINUTE),
        expiresAt: at(16 * MINUTE + HOUR),
      }) as unknown,
    ]);
    expect(
      await prisma.authToken.count({
        where: { tokenHash: hashAuthToken(first) },
      }),
    ).toBe(0);
  });

  it("replaces a used token with a live one, and never touches the verification token or another member's token", async () => {
    const userId = await seedAccount(1);
    const otherId = await seedAccount(2);
    await seedToken('fake-used-reset-token', userId, {
      purpose: 'PASSWORD_RESET',
      usedAt: at(-MINUTE),
    });
    await seedToken('fake-used-verification-token', userId, {
      purpose: 'EMAIL_VERIFICATION',
      usedAt: at(-DAY),
    });
    await seedToken('fake-other-reset-token', otherId, {
      purpose: 'PASSWORD_RESET',
    });
    const verification = await tokenRows({ purpose: 'EMAIL_VERIFICATION' });
    const other = await snapshot(otherId);

    await resetRequest({ email: MEMBER1 }).expect(202, {});

    expect(await tokenRows({ userId, purpose: 'PASSWORD_RESET' })).toEqual([
      expect.objectContaining({
        tokenHash: hex(hashAuthToken(await lastResetToken())),
        createdAt: NOW,
        expiresAt: at(HOUR),
        usedAt: null,
      }) as unknown,
    ]);
    expect(await tokenRows({ purpose: 'EMAIL_VERIFICATION' })).toEqual(
      verification,
    );
    expect(await snapshot(otherId)).toEqual(other);
  });

  describe('cooldown (gate c): an unused token under 15 min old keeps its link', () => {
    const MEMBER2 = 'member2@example.test';
    const ask = (): Promise<request.Response> =>
      resetRequest({ email: MEMBER1 }).then((response) => response);

    /** Until `count` other connections wait on a row lock (copied from the verification spec). */
    async function waitForLockWaiter(count: number): Promise<void> {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if ((row?.waiting ?? 0) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Fewer than ${count} requests waited on a row lock`);
    }

    /**
     * Holds the row `lock` takes and starts each call in turn, each queued on a lock before the
     * next starts (Postgres grants a row lock to its waiters in that order), then commits. Every
     * call is settled before this returns (copied from the verification spec's `whileLocked`).
     */
    async function whileLocked<const T extends readonly unknown[]>(
      lock: (tx: Prisma.TransactionClient) => Promise<unknown>,
      queued: { readonly [K in keyof T]: () => Promise<T[K]> },
    ): Promise<T> {
      const started: Promise<unknown>[] = [];
      try {
        await prisma.$transaction(
          async (tx) => {
            await lock(tx);
            for (const start of queued) {
              started.push(start());
              await waitForLockWaiter(started.length);
            }
          },
          { timeout: 10_000 },
        );
      } finally {
        await Promise.allSettled(started);
      }
      return (await Promise.all(started)) as unknown as T;
    }

    it.each([
      ['at the same instant', 0],
      ['1 ms before 15 min', 15 * MINUTE - 1],
    ])(
      'swallows a second request %s: an unknown address answer, nothing written or sent, the IP counted, the first link live',
      async (_, offsetMs) => {
        const userId = await seedAccount(1);
        const first = await issuedToken();
        const before = await snapshot(userId);
        clock.offsetMs = offsetMs;

        const cooled = await resetRequest({ email: MEMBER1 });
        const unknown = await resetRequest({ email: 'unknown@example.test' });

        expect(cooled.status).toBe(202);
        expect(cooled.body).toEqual({});
        expect(answer(cooled)).toEqual(answer(unknown));
        expect(await snapshot(userId)).toEqual(before);
        expect(await mails()).toHaveLength(1);
        expect(await ipCounter('password-reset-request')).toEqual(
          expect.objectContaining({ count: 3, windowStart: NOW }),
        );
        await resetCheck({ token: first }).expect(204);
      },
    );

    it('replaces the token at exactly 15 min: new times, a second mail, the old link dead', async () => {
      const userId = await seedAccount(1);
      const first = await issuedToken();
      clock.offsetMs = 15 * MINUTE;

      const second = await issuedToken();

      expect(await mails()).toHaveLength(2);
      expect(await tokenRows({ userId })).toEqual([
        expect.objectContaining({
          tokenHash: hex(hashAuthToken(second)),
          createdAt: at(15 * MINUTE),
          expiresAt: at(15 * MINUTE + HOUR),
          usedAt: null,
        }) as unknown,
      ]);
      await resetCheck({ token: first }).expect(400, TOKEN_INVALID);
      await resetCheck({ token: second }).expect(204);
    });

    it('never cools after a used token: a request at the instant of the reset mails a new live link', async () => {
      const userId = await seedAccount(1);
      const first = await issuedToken();
      await resetConfirm({
        token: first,
        newPassword: 'fake new password 5',
      }).expect(204);

      const second = await issuedToken();

      expect((await mails()).map((sent) => sent.kind)).toEqual([
        'password_reset',
        'password_changed',
        'password_reset',
      ]);
      expect(await tokenRows({ userId })).toEqual([
        expect.objectContaining({
          tokenHash: hex(hashAuthToken(second)),
          createdAt: NOW,
          usedAt: null,
        }) as unknown,
      ]);
      await resetCheck({ token: second }).expect(204);
    });

    it('replaces an unused token that expired at exactly 1 h', async () => {
      const userId = await seedAccount(1);
      await issuedToken();
      clock.offsetMs = HOUR;

      const second = await issuedToken();

      expect(await mails()).toHaveLength(2);
      expect(await tokenRows({ userId })).toEqual([
        expect.objectContaining({
          tokenHash: hex(hashAuthToken(second)),
          createdAt: at(HOUR),
          expiresAt: at(2 * HOUR),
        }) as unknown,
      ]);
    });

    it('cools the account whatever the IP asking', async () => {
      const userId = await seedAccount(1);
      await issuedToken();
      const before = await snapshot(userId);

      await resetRequest({ email: MEMBER1 }, from(OTHER_IP)).expect(202, {});

      expect(await snapshot(userId)).toEqual(before);
      expect(await mails()).toHaveLength(1);
    });

    it("cools per account: member1's link never cools member2's request", async () => {
      await seedAccount(1);
      const otherId = await seedAccount(2);
      await issuedToken();

      await resetRequest({ email: MEMBER2 }).expect(202, {});

      expect((await mails()).map((sent) => sent.to)).toEqual([
        MEMBER1,
        MEMBER2,
      ]);
      expect(await tokenRows({ userId: otherId })).toHaveLength(1);
    });

    it('cools per purpose: a fresh unused verification token never cools a reset request', async () => {
      const userId = await seedAccount(1);
      await seedToken('fake-fresh-verification-token', userId, {
        purpose: 'EMAIL_VERIFICATION',
        createdAt: NOW,
      });

      const token = await issuedToken();

      expect(await mails()).toHaveLength(1);
      expect(await tokenRows({ userId, purpose: 'PASSWORD_RESET' })).toEqual([
        expect.objectContaining({
          tokenHash: hex(hashAuthToken(token)),
        }) as unknown,
      ]);
    });

    it('lets one of five requests queued on the account lock write and mail: five identical 202, one row, the mailed token stored', async () => {
      const userId = await seedAccount(1);

      const responses = await whileLocked(
        (tx) => tx.$queryRaw`
          SELECT id FROM app_user WHERE id = ${userId}::uuid FOR UPDATE`,
        [ask, ask, ask, ask, ask],
      );

      expect(responses.map((response) => response.status)).toEqual(
        Array<number>(5).fill(202),
      );
      for (const response of responses) {
        expect(answer(response)).toEqual(answer(responses[0]));
      }
      expect(await mails()).toHaveLength(1);
      expect((await tokenRows()).map((row) => row.tokenHash)).toEqual([
        hex(hashAuthToken(await lastResetToken())),
      ]);
    });

    it.each(['cleanup', 'request'] as const)(
      'races the expired-token cleanup at 1 h, %s first (forced by a held token row lock): no 5xx, one live token',
      async (first) => {
        const userId = await seedAccount(1);
        await issuedToken();
        clock.offsetMs = HOUR;
        const sweep = (): Promise<number> =>
          new AuthCleanupService(
            prisma,
            new FixedClock(at(HOUR)),
          ).removeExpiredTokens();
        const lockToken = (tx: Prisma.TransactionClient) => tx.$queryRaw`
          SELECT token_hash FROM auth_token
          WHERE user_id = ${userId}::uuid AND purpose = 'PASSWORD_RESET'::auth_token_purpose
          FOR UPDATE`;

        const [removed, response] =
          first === 'cleanup'
            ? await whileLocked(lockToken, [sweep, ask])
            : await whileLocked(lockToken, [ask, sweep]).then(
                ([asked, swept]) => [swept, asked] as const,
              );

        expect(response.status).toBe(202);
        // Cleanup first deletes the expired row, then the request inserts; request first
        // replaces it, so the cleanup's re-check finds a live row and deletes nothing.
        expect(removed).toBe(first === 'cleanup' ? 1 : 0);
        const token = await lastResetToken();
        expect(await mails()).toHaveLength(2);
        expect(await tokenRows()).toEqual([
          expect.objectContaining({
            tokenHash: hex(hashAuthToken(token)),
            createdAt: at(HOUR),
            expiresAt: at(2 * HOUR),
          }) as unknown,
        ]);
        await resetCheck({ token }).expect(204);
      },
    );
  });

  describe('check (Decision 2): reads the token, never spends it', () => {
    type SeededToken = Parameters<typeof seedToken>[2];
    const RESET: SeededToken = { purpose: 'PASSWORD_RESET' };

    it('answers a live token 204 twice: nothing spent, only its counter written, the token never logged', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      const before = await snapshot(userId);
      const logged = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      );

      const replay = [
        await resetCheck({ token }).expect(204),
        await resetCheck({ token }).expect(204),
      ];

      for (const response of replay) {
        expect(response.text).toBe('');
        expect(response.headers['cache-control']).toBe('no-store');
      }

      expect(await snapshot(userId)).toEqual(before);
      expect(await prisma.authRateLimit.count()).toBe(2);
      expect(await tokenCounter()).toEqual(
        expect.objectContaining({ count: 2, windowStart: NOW }),
      );
      for (const spy of logged) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(token);
      }
    });

    it('is dead at exactly created_at + 1 h: live 1 ms before, 400 at and after', async () => {
      await seedAccount(1);
      const token = await issuedToken();

      clock.offsetMs = HOUR - 1;
      await resetCheck({ token }).expect(204);
      clock.offsetMs = HOUR;
      await resetCheck({ token }).expect(400, TOKEN_INVALID);
      clock.offsetMs = HOUR + 1;
      await resetCheck({ token }).expect(400, TOKEN_INVALID);
    });

    it('answers 400 to the older token once a new one is requested, 204 to the new one', async () => {
      await seedAccount(1);
      const older = await issuedToken();
      clock.offsetMs = 16 * MINUTE;
      const newer = await issuedToken();

      await resetCheck({ token: older }).expect(400, TOKEN_INVALID);
      await resetCheck({ token: newer }).expect(204);
    });

    // Seeded as 1b never issues them; `pending` set means unconfirmed with that deadline.
    it.each<[number, string, SeededToken, Date | null | undefined]>([
      [204, 'a live reset token (control)', RESET, undefined],
      [400, 'a used reset token', { ...RESET, usedAt: at(-MINUTE) }, undefined],
      [
        400,
        'a verification token',
        { purpose: 'EMAIL_VERIFICATION' },
        undefined,
      ],
      [400, 'the token of a pending account (Decision 7)', RESET, at(DAY)],
      [400, 'the token of an unverified account, no deadline', RESET, null],
      [400, 'the token of a stale pending account', RESET, at(-MINUTE)],
    ])(
      'answers %i to %s, changing nothing',
      async (status, _, row, pending) => {
        const userId = await seedAccount(
          1,
          pending === undefined ? undefined : { pendingExpiresAt: pending },
        );
        await seedToken('fake-seeded-token', userId, row);
        const before = await snapshot(userId);

        const response = await resetCheck({ token: 'fake-seeded-token' });

        expect(response.status).toBe(status);
        expect(response.headers['cache-control']).toBe('no-store');
        if (status === 400) expect(response.body).toEqual(TOKEN_INVALID);
        expect(await snapshot(userId)).toEqual(before);
      },
    );

    it.each([
      ['an unknown token', UNKNOWN_TOKEN],
      ['a malformed token', 'not a token; at all'],
      ['a token of 128 characters', 'A'.repeat(128)],
    ])(
      'answers %s with the one 400 AUTH_TOKEN_INVALID, counted, never echoed',
      async (_, token) => {
        await seedAccount(1);

        const response = await resetCheck({ token }).expect(400, TOKEN_INVALID);

        expect(response.text).not.toContain(token);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(await tokenCounter()).toEqual(
          expect.objectContaining({ count: 1 }),
        );
      },
    );

    it.each<[string, Record<string, unknown>]>([
      ['a missing token', {}],
      ['a null token', { token: null }],
      ['an empty token', { token: '' }],
      ['a number', { token: 42 }],
      ['a token of 129 characters', { token: 'A'.repeat(129) }],
      [
        'a userId field (the account never comes from the body)',
        { token: UNKNOWN_TOKEN, userId: id(1) },
      ],
    ])(
      'answers 400 VALIDATION_FAILED to %s, before any counter',
      async (_, body) => {
        const response = await resetCheck(body).expect(400);

        expect((response.body as ApiError).error.code).toBe(
          'VALIDATION_FAILED',
        );
        const sent = body.token;
        if (typeof sent === 'string' && sent !== '')
          expect(response.text).not.toContain(sent);
        expect(await prisma.authRateLimit.count()).toBe(0);
      },
    );

    it.each<[string, Record<string, string>, number, string]>([
      [
        'no X-Client-Ip',
        { 'X-Internal-Api-Key': FAKE_KEY },
        400,
        'BAD_REQUEST',
      ],
      ['no internal key', { 'X-Client-Ip': IP }, 403, 'INTERNAL_KEY_REQUIRED'],
      [
        'the preview key',
        { ...WEB, 'X-Internal-Api-Key': FAKE_PREVIEW_KEY },
        403,
        'INTERNAL_KEY_REQUIRED',
      ],
    ])(
      'answers %s with %i, before any counter',
      async (_, headers, status, code) => {
        const response = await resetCheck(
          { token: UNKNOWN_TOKEN },
          headers,
        ).expect(status);

        expect((response.body as ApiError).error.code).toBe(code);
        expect(await prisma.authRateLimit.count()).toBe(0);
      },
    );

    it('refuses the 11th check from one IP in 15 min, even with a live token; another IP, then the next window, get 204', async () => {
      await seedAccount(1);
      const token = await issuedToken();
      for (let n = 0; n < 9; n += 1) {
        await resetCheck({ token: UNKNOWN_TOKEN }).expect(400, TOKEN_INVALID);
      }
      await resetCheck({ token }).expect(204);

      const refused = await resetCheck({ token }).expect(429);

      expect(refused.body).toEqual(TOKEN_LIMITED);
      expect(refused.headers['retry-after']).toBe('900');
      expect(refused.headers['cache-control']).toBe('no-store');
      await resetCheck({ token }, from(OTHER_IP)).expect(204);
      clock.offsetMs = 15 * MINUTE;
      await resetCheck({ token }).expect(204);
    });
  });

  describe('confirm (Decision 3): one hash, then user, token and sessions in one transaction', () => {
    const OLD_PASSWORD = 'fake old password 1';
    const NEW_PASSWORD = 'fake new password 2';
    const UNAUTHORIZED = {
      error: { code: 'UNAUTHORIZED', message: SESSION_REQUIRED_MESSAGE },
    };
    const signIn = (password: string) =>
      request(app.getHttpServer())
        .post('/auth/sign-in')
        .set(WEB)
        .send({ identifier: MEMBER1, password });
    const me = (sessionToken: string) =>
      request(app.getHttpServer())
        .get('/me')
        .set({
          'X-Internal-Api-Key': FAKE_KEY,
          Authorization: `Bearer ${sessionToken}`,
        });

    async function waitForCalls(
      spy: { readonly mock: { readonly calls: unknown[] } },
      count: number,
    ): Promise<void> {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (spy.mock.calls.length >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Only ${spy.mock.calls.length} of ${count} hash calls`);
    }

    async function waitForDerives(count: number): Promise<void> {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (argon2.derives >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Only ${argon2.derives} of ${count} hashes started`);
    }

    it('changes the password, spends the token, signs every device out at once, issues no session and mails password_changed once; nothing logged, another member untouched', async () => {
      const userId = await seedAccount(1);
      const otherId = await seedAccount(2);
      await prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: await app.get(PasswordHasher).hash(OLD_PASSWORD),
        },
      });
      const signedIn = await signIn(OLD_PASSWORD).expect(200);
      const oldSession = (signedIn.body as SignInResponse).sessionToken;
      await me(oldSession).expect(200);
      const secondSession = (
        (await signIn(OLD_PASSWORD).expect(200)).body as SignInResponse
      ).sessionToken;
      await prisma.user.update({
        where: { id: otherId },
        data: {
          passwordHash: await app.get(PasswordHasher).hash(OLD_PASSWORD),
        },
      });
      const otherSession = (
        (
          await request(app.getHttpServer())
            .post('/auth/sign-in')
            .set(WEB)
            .send({
              identifier: 'member2@example.test',
              password: OLD_PASSWORD,
            })
            .expect(200)
        ).body as SignInResponse
      ).sessionToken;
      await me(otherSession).expect(200);
      const token = await issuedToken();
      const before = await snapshot(userId);
      const other = await snapshot(otherId);
      expect(await prisma.session.count()).toBe(3);
      const derives = argon2.derives;
      const logged = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      );

      const response = await resetConfirm({
        token,
        newPassword: NEW_PASSWORD,
      }).expect(204);

      expect(response.text).toBe('');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(argon2.derives).toBe(derives + 1);
      expect(await mails()).toEqual([
        { kind: 'password_reset', to: MEMBER1, token },
        { kind: 'password_changed', to: MEMBER1 },
      ]);
      await me(oldSession).expect(401, UNAUTHORIZED);
      await me(secondSession).expect(401, UNAUTHORIZED);
      await me(otherSession).expect(200);
      const after = await snapshot(userId);
      expect(after.user.sessionEpoch).toBe(before.user.sessionEpoch + 1);
      expect(after.user.passwordHash).not.toBe(before.user.passwordHash);
      expect(after.user.emailVerifiedAt).toEqual(before.user.emailVerifiedAt);
      expect(after.tokens).toEqual([{ ...before.tokens[0], usedAt: NOW }]);
      expect(await prisma.session.count()).toBe(1);
      expect(await snapshot(otherId)).toEqual(other);
      await signIn(OLD_PASSWORD).expect(401);
      await signIn(NEW_PASSWORD).expect(200);
      for (const spy of logged) {
        const calls = JSON.stringify(spy.mock.calls);
        for (const secret of [token, NEW_PASSWORD, MEMBER1]) {
          expect(calls).not.toContain(secret);
        }
      }
    });

    it('spends the token once: a replay is 400 with no hash, changes nothing and mails nothing', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      await resetConfirm({ token, newPassword: NEW_PASSWORD }).expect(204);
      const after = await snapshot(userId);

      await resetConfirm({
        token,
        newPassword: 'fake replay password 3',
      }).expect(400, TOKEN_INVALID);
      await resetCheck({ token }).expect(400, TOKEN_INVALID);

      expect(argon2.derives).toBe(1);
      expect(await snapshot(userId)).toEqual(after);
      expect(await changedMails()).toHaveLength(1);
    });

    it('still answers 204 when the password_changed mail fails: the change stands, one warning with the user id only', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      mail.failing = true;
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await resetConfirm({ token, newPassword: NEW_PASSWORD }).expect(204);

      expect(await changedMails()).toEqual([
        { kind: 'password_changed', to: MEMBER1 },
      ]);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `Sending the password_changed email to user ${userId} failed; not retried.`,
      );
      const logged = JSON.stringify(warn.mock.calls);
      for (const secret of [MEMBER1, token, NEW_PASSWORD]) {
        expect(logged).not.toContain(secret);
      }
      await signIn(NEW_PASSWORD).expect(200);
    });

    it('hands password_changed to a sender closed since the link was mailed: the change commits, the mail is not skipped', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      const before = await snapshot(userId);
      // Like ClosedEmailSender: canSend() false, and a send rejects.
      mail.open = false;
      mail.failing = true;
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await resetConfirm({ token, newPassword: NEW_PASSWORD }).expect(204);

      expect(await changedMails()).toEqual([
        { kind: 'password_changed', to: MEMBER1 },
      ]);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `Sending the password_changed email to user ${userId} failed; not retried.`,
      );
      const after = await snapshot(userId);
      expect(after.user.sessionEpoch).toBe(before.user.sessionEpoch + 1);
      expect(after.tokens).toEqual([{ ...before.tokens[0], usedAt: NOW }]);
      await signIn(NEW_PASSWORD).expect(200);
    });

    it('lets one of five parallel confirms with one token win (P2): one 204, four 400, epoch + 1, the winner hash stored, one mail', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      const before = await snapshot(userId);
      const passwords = [1, 2, 3, 4, 5].map((n) => `fake racing password ${n}`);
      const release = argon2.hold();
      const hashed = vi.spyOn(app.get(PasswordHasher), 'hash');

      const racing = passwords.map((newPassword) =>
        resetConfirm({ token, newPassword }).then((response) => response),
      );
      // Every racer reached its hash, so all five read the token live before any transaction began.
      await waitForCalls(hashed, 5);
      await waitForDerives(2);
      release();
      const responses = await Promise.all(racing);

      const statuses = responses.map((response) => response.status);
      expect([...statuses].sort((a, b) => a - b)).toEqual([
        204, 400, 400, 400, 400,
      ]);
      for (const response of responses.filter((r) => r.status === 400)) {
        expect(response.body).toEqual(TOKEN_INVALID);
      }
      const { user } = await snapshot(userId);
      expect(user.sessionEpoch).toBe(before.user.sessionEpoch + 1);
      const winner = passwords[statuses.indexOf(204)];
      const hasher = app.get(PasswordHasher);
      for (const password of passwords) {
        expect(await hasher.verify(password, user.passwordHash)).toBe(
          password === winner ? 'match' : 'mismatch',
        );
      }
      expect(await changedMails()).toEqual([
        { kind: 'password_changed', to: MEMBER1 },
      ]);
    });

    it('answers 429 AUTH_BUSY with Retry-After 1 past 2 running and 8 waiting hashes: one winner after release', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      const before = await snapshot(userId);
      const release = argon2.hold();
      const hashed = vi.spyOn(app.get(PasswordHasher), 'hash');
      const callers = 11;

      const confirms = Array.from({ length: callers }, (_, n) =>
        resetConfirm(
          { token, newPassword: `fake busy password ${n}` },
          from(`198.51.100.${n + 1}`),
        ).then((response) => response),
      );
      await waitForCalls(hashed, callers);
      await waitForDerives(2);
      await new Promise((resolve) => setTimeout(resolve, 100));
      release();
      const responses = await Promise.all(confirms);

      const busy = responses.filter((response) => response.status === 429);
      expect(busy).toHaveLength(1);
      const [refused] = busy;
      expect((refused?.body as ApiError).error.code).toBe('AUTH_BUSY');
      expect(refused?.headers['retry-after']).toBe('1');
      expect(refused?.headers['cache-control']).toBe('no-store');
      const others = responses
        .filter((response) => response.status !== 429)
        .map((response) => response.status)
        .sort((a, b) => a - b);
      expect(others).toEqual([204, ...Array<number>(callers - 2).fill(400)]);
      const { user } = await snapshot(userId);
      expect(user.sessionEpoch).toBe(before.user.sessionEpoch + 1);
      expect(await changedMails()).toHaveLength(1);
    });

    it('is dead at exactly created_at + 1 h with no hash; read live 1 ms before, it still wins after a hash that crosses the hour', async () => {
      const userId = await seedAccount(1);
      const token = await issuedToken();
      const before = await snapshot(userId);

      clock.offsetMs = HOUR;
      await resetConfirm({ token, newPassword: NEW_PASSWORD }).expect(
        400,
        TOKEN_INVALID,
      );
      expect(argon2.derives).toBe(0);
      expect(await snapshot(userId)).toEqual(before);
      expect(await changedMails()).toEqual([]);

      clock.offsetMs = HOUR - 1;
      const release = argon2.hold();
      const slow = resetConfirm({ token, newPassword: NEW_PASSWORD }).then(
        (response) => response,
      );
      await waitForDerives(1);
      clock.offsetMs = HOUR + MINUTE;
      release();

      expect((await slow).status).toBe(204);
      expect((await snapshot(userId)).tokens).toEqual([
        { ...before.tokens[0], usedAt: at(HOUR - 1) },
      ]);
      expect(await changedMails()).toHaveLength(1);
    });

    it('answers 400 with no hash to the older token once a new one is requested; the new one works', async () => {
      await seedAccount(1);
      const older = await issuedToken();
      clock.offsetMs = 16 * MINUTE;
      const newer = await issuedToken();

      await resetConfirm({ token: older, newPassword: NEW_PASSWORD }).expect(
        400,
        TOKEN_INVALID,
      );
      expect(argon2.derives).toBe(0);
      expect(await changedMails()).toEqual([]);
      await resetConfirm({ token: newer, newPassword: NEW_PASSWORD }).expect(
        204,
      );
      expect(await changedMails()).toHaveLength(1);
    });

    // Decision 7 gate: never issued by 1b; seeded to prove confirm never confirms an email.
    it.each<[string, Date | null]>([
      ['a pending account', at(DAY)],
      ['an unverified account, no deadline', null],
      ['a stale pending account', at(-MINUTE)],
    ])(
      'answers 400 to the token of %s with no hash: email_verified_at and the password untouched',
      async (_, pendingExpiresAt) => {
        const userId = await seedAccount(1, { pendingExpiresAt });
        await seedToken('fake-seeded-token', userId, {
          purpose: 'PASSWORD_RESET',
        });
        const before = await snapshot(userId);

        await resetConfirm({
          token: 'fake-seeded-token',
          newPassword: NEW_PASSWORD,
        }).expect(400, TOKEN_INVALID);

        expect(argon2.derives).toBe(0);
        expect(await snapshot(userId)).toEqual(before);
        expect(await changedMails()).toEqual([]);
      },
    );

    it.each<[string, string]>([
      ['8 characters', 'fakepw1!'],
      ['128 characters', 'a1'.padEnd(128, 'b')],
    ])(
      'accepts a password of %s: 204 on a fresh token',
      async (_, newPassword) => {
        await seedAccount(1);
        const token = await issuedToken();

        await resetConfirm({ token, newPassword }).expect(204);
      },
    );

    it.each<[string, Record<string, unknown>]>([
      ['a password of 7 characters', { newPassword: 'fake12!' }],
      ['a password with no digit or symbol', { newPassword: 'fakepassword' }],
      ['a common password', { newPassword: 'password1' }],
      ['a password of 129 characters', { newPassword: 'a1'.padEnd(129, 'b') }],
      ['a missing password', {}],
      ['a null password', { newPassword: null }],
      ['a missing token', { token: undefined, newPassword: NEW_PASSWORD }],
      ['an empty token', { token: '', newPassword: NEW_PASSWORD }],
      [
        'a userId field (the account comes from the token only)',
        { newPassword: NEW_PASSWORD, userId: id(2) },
      ],
    ])(
      'answers 400 VALIDATION_FAILED to %s: nothing counted, hashed or spent, never echoed',
      async (_, fields) => {
        const userId = await seedAccount(1);
        const token = await issuedToken();
        const before = await snapshot(userId);

        const response = await resetConfirm({ token, ...fields }).expect(400);

        expect((response.body as ApiError).error.code).toBe(
          'VALIDATION_FAILED',
        );
        expect(response.text).not.toContain(token);
        const sent = fields.newPassword;
        if (typeof sent === 'string') expect(response.text).not.toContain(sent);
        expect(await tokenCounter()).toBeNull();
        expect(argon2.derives).toBe(0);
        expect(await snapshot(userId)).toEqual(before);
        expect(await changedMails()).toEqual([]);
        await resetCheck({ token }).expect(204);
      },
    );

    it.each<[string, Record<string, string>, number, string]>([
      [
        'no X-Client-Ip',
        { 'X-Internal-Api-Key': FAKE_KEY },
        400,
        'BAD_REQUEST',
      ],
      ['no internal key', { 'X-Client-Ip': IP }, 403, 'INTERNAL_KEY_REQUIRED'],
      [
        'the preview key',
        { ...WEB, 'X-Internal-Api-Key': FAKE_PREVIEW_KEY },
        403,
        'INTERNAL_KEY_REQUIRED',
      ],
    ])(
      'answers %s with %i, before any counter or hash',
      async (_, headers, status, code) => {
        await seedAccount(1);
        const token = await issuedToken();

        const response = await resetConfirm(
          { token, newPassword: NEW_PASSWORD },
          headers,
        ).expect(status);

        expect((response.body as ApiError).error.code).toBe(code);
        expect(await tokenCounter()).toBeNull();
        expect(argon2.derives).toBe(0);
      },
    );

    it('shares the 10 per IP per 15 min with check (Decision 5): the 11th call is 429 with Retry-After, no hash, the token kept', async () => {
      await seedAccount(1);
      const token = await issuedToken();
      for (let n = 0; n < 5; n += 1) {
        await resetCheck({ token: UNKNOWN_TOKEN }).expect(400, TOKEN_INVALID);
        await resetConfirm({
          token: UNKNOWN_TOKEN,
          newPassword: NEW_PASSWORD,
        }).expect(400, TOKEN_INVALID);
      }

      const refused = await resetConfirm({
        token,
        newPassword: NEW_PASSWORD,
      }).expect(429);

      expect(refused.body).toEqual(TOKEN_LIMITED);
      expect(refused.headers['retry-after']).toBe('900');
      expect(refused.headers['cache-control']).toBe('no-store');
      await resetCheck({ token }).expect(429, TOKEN_LIMITED);
      expect(argon2.derives).toBe(0);
      expect(await changedMails()).toEqual([]);
      await resetConfirm(
        { token, newPassword: NEW_PASSWORD },
        from(OTHER_IP),
      ).expect(204);
      expect(await changedMails()).toHaveLength(1);
    });
  });

  describe('a database failure (ADR 0021 "Consistency vs availability")', () => {
    const outage = (): Prisma.PrismaClientKnownRequestError =>
      new Prisma.PrismaClientKnownRequestError('fake: database unreachable', {
        code: 'P1001',
        clientVersion: 'test',
      });
    const SERVICE_UNAVAILABLE = {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The service is temporarily unavailable. Try again later.',
      },
    };

    it.each([
      ['check: the token read', 'check'],
      ['confirm: the token read', 'confirm'],
      ['confirm: revokeAll, after the hash and the consume ran', 'revokeAll'],
    ] as const)(
      'answers %s failing with the generic 503 envelope: nothing spent, changed or mailed, nothing echoed',
      async (_, failing) => {
        const userId = await seedAccount(1);
        const token = await issuedToken();
        const before = await snapshot(userId);
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        if (failing === 'revokeAll') {
          vi.spyOn(app.get(SessionService), 'revokeAll').mockRejectedValueOnce(
            outage(),
          );
        } else {
          // The counter is the first $queryRaw: it counts, then the token read fails.
          const original = prisma.$queryRaw.bind(prisma);
          vi.spyOn(prisma, '$queryRaw')
            .mockImplementationOnce(original)
            .mockRejectedValueOnce(outage());
        }
        const route = failing === 'check' ? 'check' : 'confirm';
        const newPassword = 'fake outage password 4';

        const response = await request(app.getHttpServer())
          .post(`/auth/password-reset/${route}`)
          .set(WEB)
          .send(route === 'check' ? { token } : { token, newPassword });

        expect(response.status).toBe(503);
        expect(response.body).toEqual(SERVICE_UNAVAILABLE);
        expect(response.text).not.toContain(token);
        expect(response.text).not.toContain(newPassword);
        expect(await snapshot(userId)).toEqual(before);
        expect(await changedMails()).toEqual([]);
        await resetCheck({ token }).expect(204);
      },
    );

    // Its own test, not a row above: here the change commits, so the opposite holds afterwards.
    it('answers 503 when the COMMIT ran but its answer was lost: the password changed, no mail (ADR 0021 gate b, open)', async () => {
      await seedAccount(1);
      const token = await issuedToken();
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const original = prisma.$transaction.bind(prisma);
      vi.spyOn(prisma, '$transaction').mockImplementationOnce(
        async (...args: Parameters<typeof original>) => {
          await original(...args);
          throw outage();
        },
      );
      const newPassword = 'fake outage password 5';

      const response = await resetConfirm({ token, newPassword });

      expect(response.status).toBe(503);
      expect(response.body).toEqual(SERVICE_UNAVAILABLE);
      expect(await changedMails()).toEqual([]);
      await request(app.getHttpServer())
        .post('/auth/sign-in')
        .set(WEB)
        .send({ identifier: MEMBER1, password: newPassword })
        .expect(200);
    });
  });
});
