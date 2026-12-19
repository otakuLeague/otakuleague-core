import { createSecretKey } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { visitorKeyFromClientIp } from '../common/api-caller';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthEmailDispatcher } from './auth-email-dispatcher';
import { clientIpKey } from './auth-rate-limit-rules';
import type { AuthRateLimiter } from './auth-rate-limiter';
import type { EmailBudget, EmailBudgetDecision } from './email-budget';
import type { PasswordHasher } from './password-hasher';
import { isUsernameKeyConflict, SignUpService } from './sign-up.service';

// No database: the real flow and the stored rows are in email-verification.integration.spec.ts.
const IP = clientIpKey(visitorKeyFromClientIp('203.0.113.7'));
if (IP === null) throw new Error('203.0.113.7 is a client IP');
const NOW = new Date('2026-12-01T12:00:00.000Z');
const USER_ID = '00000000-0000-4000-a000-000000000001';
const SIGN_UP = {
  username: 'Frieren',
  email: 'Frieren@Example.test',
  password: 'fake password 1',
  ip: IP,
};

type Sql = [TemplateStringsArray, ...unknown[]];

/** Names each statement by what it writes, so a test can read the order. */
function statementOf(sql: Sql): string {
  const text = sql[0].join('?');
  if (text.includes('INSERT INTO auth_username_hold')) return 'hold';
  if (text.includes('DELETE FROM app_user')) return 'stale';
  if (text.includes('SELECT EXISTS')) return 'exists';
  if (text.includes('INSERT INTO app_user')) return 'user';
  if (text.includes('FOR UPDATE')) return 'lock';
  if (text.includes('INSERT INTO auth_token')) return 'token';
  return 'unknown';
}

/** `account`: whether the user upsert (sign-up) or the lock (resend) finds a pending account. */
function setup(options: {
  readonly account: boolean;
  readonly spend: () => Promise<EmailBudgetDecision>;
}) {
  const order: string[] = [];
  const answer = (sql: Sql): unknown[] | number => {
    const statement = statementOf(sql);
    order.push(statement);
    if (statement === 'exists') return [{ found: false }];
    if (statement === 'user' || statement === 'lock') {
      return options.account ? [{ id: USER_ID, username: 'Frieren' }] : [];
    }
    return 1;
  };
  const tx = {
    $queryRaw: (...sql: Sql) => Promise.resolve(answer(sql)),
    $executeRaw: (...sql: Sql) => Promise.resolve(answer(sql)),
  };
  const commit = vi.fn();
  const spend = vi.fn<EmailBudget['spend']>(() => {
    order.push('spend');
    return options.spend();
  });
  const dispatch = vi.fn<AuthEmailDispatcher['dispatch']>();
  let drawn = 0;
  const service = new SignUpService(
    {
      // The "taken" read, outside the transaction.
      $queryRaw: () => Promise.resolve([{ taken: false }]),
      // Like Prisma: a throw inside the work rejects (rolls back); the commit follows success.
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) => {
        const committed = await work(tx);
        commit();
        return committed;
      },
    } as unknown as PrismaService,
    {
      check: () => Promise.resolve({ kind: 'allowed' }),
    } as unknown as AuthRateLimiter,
    { hmacKey: () => createSecretKey(Buffer.alloc(32, 1)) },
    {
      hash: () => Promise.resolve('$argon2id$fake'),
    } as unknown as PasswordHasher,
    { canSend: () => true, dispatch } as unknown as AuthEmailDispatcher,
    { spend } as unknown as EmailBudget,
    { now: () => NOW },
    {
      uuid: () => USER_ID,
      bytes: (size) => Buffer.alloc(size, (drawn += 1)),
    },
  );
  return { service, order, spend, commit, dispatch };
}

const SPENT = () => Promise.resolve({ kind: 'spent' } as const);
const REFUSED = () =>
  Promise.resolve({ kind: 'refused', scope: 'address' } as const);
const SIGN_UP_STATEMENTS = ['hold', 'stale', 'exists', 'user', 'spend'];

describe('SignUpService and the email budget (ADR 0020 Addendum OTA-225)', () => {
  it('spends after the user upsert and before the token, then mails', async () => {
    const { service, order, spend, commit, dispatch } = setup({
      account: true,
      spend: SPENT,
    });

    const outcome = await service.signUp(SIGN_UP);

    expect(outcome).toMatchObject({ kind: 'accepted' });
    expect(order).toEqual([...SIGN_UP_STATEMENTS, 'token']);
    expect(spend).toHaveBeenCalledWith(expect.anything(), {
      kind: 'email_verification',
      address: 'frieren@example.test',
      now: NOW,
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'email_verification' }),
      USER_ID,
    );
  });

  it.each([
    ['a pending account', true],
    ['a registered account (the notice)', false],
  ])(
    'refused for %s: rolled back, no token written, nothing sent, the same 202',
    async (_, account) => {
      const { service, order, spend, commit, dispatch } = setup({
        account,
        spend: REFUSED,
      });

      const outcome = await service.signUp(SIGN_UP);

      expect(outcome.kind === 'accepted' && outcome.bindingToken).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );
      expect(order).toEqual(SIGN_UP_STATEMENTS);
      expect(spend.mock.calls[0]?.[1].kind).toBe(
        account ? 'email_verification' : 'sign_up_notice',
      );
      expect(commit).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it('mails the notice to a registered account within budget', async () => {
    const { service, order, dispatch } = setup({
      account: false,
      spend: SPENT,
    });

    await service.signUp(SIGN_UP);

    expect(order).toEqual(SIGN_UP_STATEMENTS);
    expect(dispatch).toHaveBeenCalledWith(
      { kind: 'sign_up_notice', to: 'frieren@example.test' },
      null,
    );
  });

  it('lets a database error in the budget propagate (503): no token, nothing sent', async () => {
    const { service, order, dispatch } = setup({
      account: true,
      spend: () => Promise.reject(new Error('connection lost')),
    });

    await expect(service.signUp(SIGN_UP)).rejects.toThrow('connection lost');
    expect(order).not.toContain('token');
    expect(dispatch).not.toHaveBeenCalled();
  });

  describe('resend', () => {
    const attempt = { email: SIGN_UP.email, ip: IP };

    it('spends after the account lock and before the token, then mails', async () => {
      const { service, order, dispatch } = setup({
        account: true,
        spend: SPENT,
      });

      await expect(service.resendVerification(attempt)).resolves.toEqual({
        kind: 'accepted',
      });

      expect(order).toEqual(['lock', 'spend', 'token']);
      expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('refused: rolled back before the token, nothing sent, the same 202', async () => {
      const { service, order, commit, dispatch } = setup({
        account: true,
        spend: REFUSED,
      });

      await expect(service.resendVerification(attempt)).resolves.toEqual({
        kind: 'accepted',
      });

      expect(order).toEqual(['lock', 'spend']);
      expect(commit).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('spends nothing for an address with no pending account', async () => {
      const { service, spend, dispatch } = setup({
        account: false,
        spend: SPENT,
      });

      await service.resendVerification(attempt);

      expect(spend).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });
  });
});

function knownError(
  code: string,
  meta: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('fake database error', {
    code,
    clientVersion: 'test',
    meta,
  });
}

/** A raw-query failure as the pg adapter wraps it. */
const rawError = (cause: Record<string, unknown>) =>
  knownError('P2010', {
    driverAdapterError: { name: 'DriverAdapterError', cause },
  });

describe('isUsernameKeyConflict', () => {
  it.each([
    [
      'a raw unique violation naming the column',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { fields: ['username_key'] },
      }),
    ],
    [
      'a raw unique violation naming the index',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { index: 'app_user_username_key_key' },
      }),
    ],
    [
      'a raw 23505 known only by its message',
      rawError({
        kind: 'postgres',
        originalCode: '23505',
        originalMessage:
          'duplicate key value violates unique constraint "app_user_username_key_key"',
      }),
    ],
    [
      'a P2002 with its target',
      knownError('P2002', { target: ['username_key'] }),
    ],
  ])('maps %s to the 409', (_, error) => {
    expect(isUsernameKeyConflict(error)).toBe(true);
  });

  it.each([
    [
      'a unique violation on the email',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { fields: ['email'] },
      }),
    ],
    [
      'another raw failure that quotes the column',
      rawError({
        kind: 'postgres',
        originalCode: '57014',
        originalMessage: 'canceling statement: username_key',
      }),
    ],
    [
      'another known error naming the column',
      knownError('P2025', { target: ['username_key'] }),
    ],
    ['a plain error', new Error('username_key')],
    ['a non-error', 'username_key'],
  ])('leaves %s alone (it propagates)', (_, error) => {
    expect(isUsernameKeyConflict(error)).toBe(false);
  });
});
