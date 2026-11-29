import { type INestApplication, Logger } from '@nestjs/common';
import type { ApiError } from '@otakuleague/shared-types';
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
import { Clock } from '../common/clock-and-random.module';
import { InternalKeySettings } from '../common/internal-key.guard';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { createTestApp, SequentialRandom } from '../testing/test-app';
import { truncateAllTables } from '../testing/test-database';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import { type AuthEmail, EmailSender } from './email-sender';
import { RESET_REQUEST_LIMITED_MESSAGE } from './password-reset.controller';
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

/** Keeps every mail: the test reads the token from the member's mailbox; `open` is canSend(). */
class RecordingEmailSender extends EmailSender {
  readonly sent: AuthEmail[] = [];
  open = true;

  canSend(): boolean {
    return this.open;
  }

  send(email: AuthEmail): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

const clock = new MovableClock();
const mail = new RecordingEmailSender();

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

describe('POST /auth/password-reset/request (ADR 0021 Decision 1)', () => {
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
    },
  ): Promise<void> {
    await prisma.authToken.create({
      data: {
        tokenHash: hashAuthToken(token),
        purpose: row.purpose,
        userId,
        createdAt: at(-HOUR),
        expiresAt: at(HOUR / 2),
        usedAt: row.usedAt ?? null,
      },
    });
  }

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
    mail.sent.splice(0);
  });

  afterEach(() => {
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

  it('refuses the 11th request from one IP in an hour with no token written; another IP, then the next hour, get 202', async () => {
    await seedAccount(1);
    for (let n = 0; n < 10; n += 1) {
      await resetRequest({ email: MEMBER1 }).expect(202, {});
    }
    const tenth = await lastResetToken();

    const refused = await resetRequest({ email: MEMBER1 }).expect(429);

    expect(refused.body).toEqual(LIMITED);
    expect(refused.headers['retry-after']).toBe('3600');
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(await mails()).toHaveLength(10);
    expect((await tokenRows()).map((row) => row.tokenHash)).toEqual([
      hex(hashAuthToken(tenth)),
    ]);
    await resetRequest({ email: MEMBER1 }, from(OTHER_IP)).expect(202, {});
    clock.offsetMs = HOUR;
    await resetRequest({ email: MEMBER1 }).expect(202, {});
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
    expect(await mails()).toHaveLength(30);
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
    // Past a 15 min cooldown, so slice 1f keeps this test as it is.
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
});
