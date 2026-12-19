import { createSecretKey } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { normaliseIdentifier } from './credential-rules';
import { EmailBudget, type EmailBudgetAlerts } from './email-budget';
import type { EmailBudgetSpend } from './email-budget-rules';

// No database: the statements' effect is in the integration spec (email-verification, budget).
const HMAC_KEY = createSecretKey(Buffer.alloc(32, 3));
const ADDRESS = normaliseIdentifier('frieren@example.test');
const NOW = new Date('2026-12-01T15:30:00.000Z');

type Sql = [TemplateStringsArray, ...unknown[]];

/** Each counter statement answers from `rows` in order: a row is a spent count, none a refusal. */
function setup(...rows: readonly (readonly object[])[]) {
  const queryRaw = vi.fn<(...sql: Sql) => Promise<unknown[]>>();
  for (const answer of rows) queryRaw.mockResolvedValueOnce([...answer]);
  const poolExhausted = vi.fn<EmailBudgetAlerts['poolExhausted']>();
  const warn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  const budget = new EmailBudget(
    { hmacKey: () => HMAC_KEY },
    { poolExhausted },
  );
  const tx = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;
  const spend = (overrides: Partial<EmailBudgetSpend> = {}) =>
    budget.spend(tx, {
      kind: 'email_verification',
      address: ADDRESS,
      now: NOW,
      ...overrides,
    });
  return { spend, queryRaw, poolExhausted, warn };
}

const SPENT_ROW = [{ count: 1 }];

describe('EmailBudget.spend', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts the address, then the pool, each only while under its limit', async () => {
    const { spend, queryRaw, warn } = setup(SPENT_ROW, SPENT_ROW);

    await expect(spend()).resolves.toEqual({ kind: 'spent' });

    expect(queryRaw).toHaveBeenCalledTimes(2);
    const [address, pool] = queryRaw.mock.calls;
    expect(address?.[0].join('?')).toContain('OR budget.count < ?::int');
    expect(address).toContain(5);
    expect(pool).toContain(250);
    expect(pool).toContain('2026-12-01T00:00:00.000Z');
    expect(warn).not.toHaveBeenCalled();
  });

  it('stops at a refused address: the pool is not counted, one warning without the address, no alert', async () => {
    const { spend, queryRaw, poolExhausted, warn } = setup([]);

    await expect(spend()).resolves.toEqual({
      kind: 'refused',
      scope: 'address',
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(poolExhausted).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = JSON.stringify(warn.mock.calls);
    expect(line).toContain('email_verification');
    expect(line).toContain('scope address');
    expect(line).not.toContain('frieren');
  });

  it('alerts a used-up pool once per pool per UTC day', async () => {
    const refusals = Array.from({ length: 4 }, () => [SPENT_ROW, []]).flat();
    const { spend, poolExhausted, warn } = setup(...refusals);
    const nextDay = new Date('2026-12-02T00:00:00.000Z');

    await expect(spend()).resolves.toEqual({
      kind: 'refused',
      scope: 'global',
    });
    await spend({ kind: 'sign_up_notice' });
    await spend({ kind: 'password_reset' });
    await spend({ now: nextDay });

    expect(poolExhausted.mock.calls).toEqual([
      ['sign_up'],
      ['reset'],
      ['sign_up'],
    ]);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('frieren');
  });

  it('lets a database error propagate: never a pass', async () => {
    const { spend, queryRaw } = setup();
    queryRaw.mockRejectedValueOnce(new Error('connection lost'));

    await expect(spend()).rejects.toThrow('connection lost');
  });
});
