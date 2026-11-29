import { createSecretKey } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { visitorKeyFromClientIp } from '../common/api-caller';
import type { Random } from '../common/clock-and-random.module';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthEmailDispatcher } from './auth-email-dispatcher';
import {
  clientIpKey,
  perIpHits,
  type RateLimitDecision,
} from './auth-rate-limit-rules';
import type { AuthRateLimiter } from './auth-rate-limiter';
import { PasswordResetService } from './password-reset.service';
import { hashAuthToken } from './sign-up-rules';

// No database: every collaborator is a fake. The real flow: password-reset.integration.spec.ts.
const IP = clientIpKey(visitorKeyFromClientIp('203.0.113.7'));
if (IP === null) throw new Error('203.0.113.7 is a client IP');
const HMAC_KEY = createSecretKey(Buffer.alloc(32, 1));
const NOW = new Date('2026-11-29T12:00:00.000Z');
const TOKEN = 'fake-reset-token-'.padEnd(43, 'A');
const USER_ID = '00000000-0000-4000-a000-000000000001';

function setup(options: {
  readonly check?: () => Promise<RateLimitDecision>;
  readonly read?: () => Promise<{ userId: string }[]>;
}) {
  const check = vi.fn(
    options.check ?? (() => Promise.resolve({ kind: 'allowed' } as const)),
  );
  const queryRaw = vi.fn<
    (sql: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  >(() => options.read?.() ?? Promise.resolve([{ userId: USER_ID }]));
  // Only `$queryRaw` exists: a write, a transaction or a mail would throw here.
  const service = new PasswordResetService(
    { $queryRaw: queryRaw } as unknown as PrismaService,
    { check } as unknown as AuthRateLimiter,
    { hmacKey: () => HMAC_KEY },
    {} as AuthEmailDispatcher,
    { now: () => NOW },
    {} as Random,
  );
  return { service, check, queryRaw };
}

describe('PasswordResetService.checkToken', () => {
  it('counts the IP under password-reset-token first, then reads the SHA-256 of the token at the clock instant: live', async () => {
    const { service, check, queryRaw } = setup({});

    await expect(service.checkToken({ token: TOKEN, ip: IP })).resolves.toEqual(
      { kind: 'live' },
    );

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
