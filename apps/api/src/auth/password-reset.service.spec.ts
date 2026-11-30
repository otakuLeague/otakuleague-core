import { createSecretKey } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { visitorKeyFromClientIp } from '../common/api-caller';
import { ApiException } from '../common/api.exception';
import type { Random } from '../common/clock-and-random.module';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthEmailDispatcher } from './auth-email-dispatcher';
import {
  clientIpKey,
  perIpHits,
  type RateLimitDecision,
} from './auth-rate-limit-rules';
import type { AuthRateLimiter } from './auth-rate-limiter';
import { AUTH_BUSY, type PasswordHasher } from './password-hasher';
import {
  PASSWORD_RESET_COOLDOWN_MS,
  PASSWORD_RESET_TOKEN_TTL_MS,
  PasswordResetService,
} from './password-reset.service';
import type { SessionService } from './session.service';
import { hashAuthToken } from './sign-up-rules';

// No database: every collaborator is a fake. The real flow: password-reset.integration.spec.ts.
const IP = clientIpKey(visitorKeyFromClientIp('203.0.113.7'));
if (IP === null) throw new Error('203.0.113.7 is a client IP');
const HMAC_KEY = createSecretKey(Buffer.alloc(32, 1));
const NOW = new Date('2026-11-29T12:00:00.000Z');
const TOKEN = 'fake-reset-token-'.padEnd(43, 'A');
const USER_ID = '00000000-0000-4000-a000-000000000001';
const MEMBER_EMAIL = 'member1@example.test';
const NEW_PASSWORD = 'fake new password 1';
const NEW_HASH = '$argon2id$fake-new-hash';

type Sql = [TemplateStringsArray, ...unknown[]];

function setup(options: {
  readonly check?: () => Promise<RateLimitDecision>;
  readonly read?: () => Promise<{ userId: string }[]>;
  readonly hash?: () => Promise<string>;
  /** Rows matched by confirm's two updates, in order: the user, then the token. */
  readonly writes?: readonly [number, number];
}) {
  const check = vi.fn(
    options.check ?? (() => Promise.resolve({ kind: 'allowed' } as const)),
  );
  const queryRaw = vi.fn<(...sql: Sql) => Promise<unknown[]>>(
    () => options.read?.() ?? Promise.resolve([{ userId: USER_ID }]),
  );
  const [userRows, tokenRows] = options.writes ?? [1, 1];
  // The user update returns the stored address of each row it changed.
  const userUpdate = vi.fn<(...sql: Sql) => Promise<{ email: string }[]>>(
    () =>
      Promise.resolve(
        Array.from({ length: userRows }, () => ({ email: MEMBER_EMAIL })),
      ),
  );
  const executeRaw = vi
    .fn<(...sql: Sql) => Promise<number>>()
    .mockResolvedValueOnce(tokenRows);
  const tx = { $queryRaw: userUpdate, $executeRaw: executeRaw };
  const commit = vi.fn();
  // Like Prisma: a throw inside the work rejects the transaction (and rolls it back); the commit
  // runs once the work resolved.
  const transaction = vi.fn<
    (
      work: (client: typeof tx) => Promise<unknown>,
      options?: object,
    ) => Promise<unknown>
  >(async (work) => {
    const committed = await work(tx);
    commit();
    return committed;
  });
  const hash = vi.fn(options.hash ?? (() => Promise.resolve(NEW_HASH)));
  const revokeAll = vi.fn<(userId: string, tx: unknown) => Promise<void>>(() =>
    Promise.resolve(),
  );
  // `dispatch` only: confirm must never ask canSend() (gate b). No Random: a drawn token throws.
  const dispatch = vi.fn<AuthEmailDispatcher['dispatch']>();
  const service = new PasswordResetService(
    {
      $queryRaw: queryRaw,
      $transaction: transaction,
    } as unknown as PrismaService,
    { check } as unknown as AuthRateLimiter,
    { hmacKey: () => HMAC_KEY },
    { dispatch } as unknown as AuthEmailDispatcher,
    { hash } as unknown as PasswordHasher,
    { revokeAll } as unknown as SessionService,
    { now: () => NOW },
    {} as Random,
  );
  return {
    service,
    check,
    queryRaw,
    hash,
    transaction,
    commit,
    userUpdate,
    executeRaw,
    revokeAll,
    dispatch,
    tx,
  };
}

/** Each statement's text with `?` for its values, so a test can read its predicates. */
const textOf = (call: Sql | undefined): string => call?.[0].join('?') ?? '';

describe('PasswordResetService.requestReset: the cooldown (ADR 0021 gate c)', () => {
  /** A confirmed account whose cooldown read finds `cooling` rows. */
  function setupRequest(cooling: readonly object[]) {
    const queryRaw = vi
      .fn<(...sql: Sql) => Promise<unknown[]>>()
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([...cooling]);
    const executeRaw = vi.fn<(...sql: Sql) => Promise<number>>(() =>
      Promise.resolve(1),
    );
    const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw };
    const dispatch = vi.fn();
    const service = new PasswordResetService(
      {
        $transaction: (work: (client: typeof tx) => Promise<unknown>) =>
          work(tx),
      } as unknown as PrismaService,
      {
        check: () => Promise.resolve({ kind: 'allowed' }),
      } as unknown as AuthRateLimiter,
      { hmacKey: () => HMAC_KEY },
      { canSend: () => true, dispatch } as unknown as AuthEmailDispatcher,
      {} as PasswordHasher,
      {} as SessionService,
      { now: () => NOW },
      { uuid: () => USER_ID, bytes: (size) => Buffer.alloc(size, 7) },
    );
    return { service, queryRaw, executeRaw, dispatch };
  }
  const attempt = { email: 'member1@example.test', ip: IP };

  it('locks the account, then reads its unused token created after exactly now - 15 min, then upserts', async () => {
    const { service, queryRaw, executeRaw, dispatch } = setupRequest([]);

    await expect(service.requestReset(attempt)).resolves.toEqual({
      kind: 'accepted',
    });

    const [lock, cooldown] = queryRaw.mock.calls;
    expect(textOf(lock)).toContain('FOR UPDATE');
    expect(cooldown?.slice(1)).toEqual([USER_ID, '2026-11-29T11:45:00.000Z']);
    for (const clause of [
      "purpose = 'PASSWORD_RESET'",
      'used_at IS NULL',
      'created_at > ?::timestamptz',
    ]) {
      expect(textOf(cooldown)).toContain(clause);
    }
    expect(textOf(cooldown)).not.toMatch(/FOR UPDATE|JOIN|INSERT|DELETE/);
    expect(textOf(executeRaw.mock.calls[0])).toContain(
      'INSERT INTO auth_token',
    );
    const order = [
      queryRaw.mock.invocationCallOrder[0],
      queryRaw.mock.invocationCallOrder[1],
      executeRaw.mock.invocationCallOrder[0],
    ].map((call) => call ?? 0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('answers a cooled request accepted with no write and no mail', async () => {
    const { service, executeRaw, dispatch } = setupRequest([{ cooling: 1 }]);

    await expect(service.requestReset(attempt)).resolves.toEqual({
      kind: 'accepted',
    });
    expect(executeRaw).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('cools for 15 min, less than a token lives, so a cooled link still works', () => {
    expect(PASSWORD_RESET_COOLDOWN_MS).toBe(15 * 60_000);
    expect(PASSWORD_RESET_COOLDOWN_MS).toBeLessThan(
      PASSWORD_RESET_TOKEN_TTL_MS,
    );
  });
});

describe('PasswordResetService.checkToken', () => {
  it('counts the IP under password-reset-token first, then reads the SHA-256 of the token at the clock instant: live', async () => {
    const { service, check, queryRaw, hash, transaction } = setup({});

    await expect(service.checkToken({ token: TOKEN, ip: IP })).resolves.toEqual(
      { kind: 'live' },
    );
    expect(hash).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();

    expect(check).toHaveBeenCalledExactlyOnceWith(
      perIpHits(HMAC_KEY, 'password-reset-token', IP),
    );
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(check.mock.invocationCallOrder[0]).toBeLessThan(
      queryRaw.mock.invocationCallOrder[0] ?? 0,
    );
    const [sql, ...values] = queryRaw.mock.calls[0] ?? [];
    expect(values).toEqual([hashAuthToken(TOKEN), NOW.toISOString()]);
    const text = sql?.join('?') ?? '';
    for (const clause of [
      "t.purpose = 'PASSWORD_RESET'",
      't.used_at IS NULL',
      't.expires_at > ?::timestamptz',
      'u.email_verified_at IS NOT NULL',
    ]) {
      expect(text).toContain(clause);
    }
    expect(text).not.toMatch(/FOR UPDATE|UPDATE |INSERT|DELETE/);
  });

  it('answers token_invalid when no live row matches', async () => {
    const { service } = setup({ read: () => Promise.resolve([]) });

    await expect(service.checkToken({ token: TOKEN, ip: IP })).resolves.toEqual(
      { kind: 'token_invalid' },
    );
  });

  it('answers rate_limited with the limiter retry, before any read', async () => {
    const { service, queryRaw } = setup({
      check: () => Promise.resolve({ kind: 'limited', retryAfterSeconds: 42 }),
    });

    await expect(service.checkToken({ token: TOKEN, ip: IP })).resolves.toEqual(
      { kind: 'rate_limited', retryAfterSeconds: 42 },
    );
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    ['the counter', 'check'],
    ['the read', 'read'],
  ] as const)(
    'propagates a database error from %s unchanged: never live',
    async (_, failing) => {
      const outage = new Error('fake database outage');
      const { service } = setup({ [failing]: () => Promise.reject(outage) });

      await expect(service.checkToken({ token: TOKEN, ip: IP })).rejects.toBe(
        outage,
      );
    },
  );
});

describe('PasswordResetService.confirmReset (ADR 0021 Decision 3)', () => {
  const attempt = { token: TOKEN, newPassword: NEW_PASSWORD, ip: IP };

  it('counts the IP, reads at the instant, hashes once, then user, token and sessions in one READ COMMITTED transaction, then mails password_changed', async () => {
    const mocks = setup({});
    const { service, check, queryRaw, hash, transaction, executeRaw } = mocks;
    const { userUpdate, dispatch } = mocks;

    await expect(service.confirmReset(attempt)).resolves.toEqual({
      kind: 'password_changed',
    });

    expect(check).toHaveBeenCalledExactlyOnceWith(
      perIpHits(HMAC_KEY, 'password-reset-token', IP),
    );
    const at = NOW.toISOString();
    expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
      hashAuthToken(TOKEN),
      at,
    ]);
    expect(hash).toHaveBeenCalledExactlyOnceWith(NEW_PASSWORD);
    expect(transaction.mock.calls[0]?.[1]).toEqual({
      isolationLevel: 'ReadCommitted',
    });
    expect(userUpdate).toHaveBeenCalledOnce();
    expect(executeRaw).toHaveBeenCalledOnce();
    const [user] = userUpdate.mock.calls;
    const [token] = executeRaw.mock.calls;
    expect(user?.slice(1)).toEqual([NEW_HASH, at, USER_ID]);
    expect(textOf(user)).toContain('UPDATE app_user SET password_hash');
    expect(textOf(user)).toContain('email_verified_at IS NOT NULL');
    expect(textOf(user)).toContain('RETURNING email');
    expect(textOf(user)).not.toMatch(/email_verified_at =|session_epoch/);
    expect(token?.slice(1)).toEqual([at, hashAuthToken(TOKEN), USER_ID, at]);
    for (const clause of [
      "purpose = 'PASSWORD_RESET'",
      'used_at IS NULL',
      'expires_at > ?::timestamptz',
    ]) {
      expect(textOf(token)).toContain(clause);
    }
    expect(mocks.revokeAll).toHaveBeenCalledExactlyOnceWith(USER_ID, mocks.tx);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      { kind: 'password_changed', to: MEMBER_EMAIL },
      USER_ID,
    );
    // The mail only once the work resolved and the transaction committed.
    const order = [
      check,
      queryRaw,
      hash,
      transaction,
      userUpdate,
      executeRaw,
      mocks.revokeAll,
      mocks.commit,
      dispatch,
    ].map((mock) => mock.mock.invocationCallOrder[0] ?? 0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('answers token_invalid to a dead token with no hash, no transaction and no mail (P4)', async () => {
    const { service, hash, transaction, dispatch } = setup({
      read: () => Promise.resolve([]),
    });

    await expect(service.confirmReset(attempt)).resolves.toEqual({
      kind: 'token_invalid',
    });
    expect(hash).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('answers rate_limited before any read or hash, with no mail', async () => {
    const { service, queryRaw, hash, dispatch } = setup({
      check: () => Promise.resolve({ kind: 'limited', retryAfterSeconds: 42 }),
    });

    await expect(service.confirmReset(attempt)).resolves.toEqual({
      kind: 'rate_limited',
      retryAfterSeconds: 42,
    });
    expect(queryRaw).not.toHaveBeenCalled();
    expect(hash).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('propagates AUTH_BUSY from the hasher with nothing spent: no transaction, no mail', async () => {
    const busy = new ApiException(
      HttpStatus.TOO_MANY_REQUESTS,
      { code: AUTH_BUSY, message: 'fake busy' },
      { retryAfterSeconds: 1 },
    );
    const { service, transaction, dispatch } = setup({
      hash: () => Promise.reject(busy),
    });

    await expect(service.confirmReset(attempt)).rejects.toBe(busy);
    expect(transaction).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each<[string, [number, number], number]>([
    ['no confirmed user (Decision 7 gate)', [0, 1], 0],
    ['a token spent or replaced since the read', [1, 0], 1],
  ])(
    'rolls back and answers token_invalid when the transaction finds %s: no revocation, no mail',
    async (_, writes, consumes) => {
      const mocks = setup({ writes });
      const { service, userUpdate, executeRaw, revokeAll, dispatch } = mocks;

      await expect(service.confirmReset(attempt)).resolves.toEqual({
        kind: 'token_invalid',
      });
      expect(userUpdate).toHaveBeenCalledOnce();
      expect(executeRaw).toHaveBeenCalledTimes(consumes);
      expect(revokeAll).not.toHaveBeenCalled();
      expect(mocks.commit).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it('propagates a database error at COMMIT unchanged, after all three statements ran: never password_changed, no mail', async () => {
    const outage = new Error('fake database outage');
    const { service, transaction, revokeAll, dispatch, tx } = setup({});
    transaction.mockImplementationOnce(async (work) => {
      await work(tx);
      throw outage;
    });

    await expect(service.confirmReset(attempt)).rejects.toBe(outage);
    expect(revokeAll).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
