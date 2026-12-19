import { createSecretKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { rateLimitKey } from './auth-rate-limit-rules';
import { normaliseIdentifier } from './credential-rules';
import {
  EMAIL_BUDGET_LIMITS,
  EMAIL_BUDGET_POOL_OF,
  EMAIL_BUDGET_WINDOW_MS,
  emailBudgetCounters,
  type UtcDay,
  utcDayOf,
} from './email-budget-rules';

const HMAC_KEY = createSecretKey(
  Buffer.from('fake-auth-hmac-key-'.padEnd(64, '0')),
);
const FRIEREN = normaliseIdentifier('frieren@example.test');
const NOW = new Date('2026-12-01T15:30:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const counters = (
  kind: Parameters<typeof emailBudgetCounters>[1]['kind'],
  now: Date = NOW,
) => emailBudgetCounters(HMAC_KEY, { kind, address: FRIEREN, now });

describe('the email budget rules (ADR 0020 Addendum OTA-225)', () => {
  it('pins N1 and N2: 5 per address per 24 h, 250 sign-up and 50 reset mails per UTC day', () => {
    expect(EMAIL_BUDGET_LIMITS).toEqual({
      address: 5,
      pools: { sign_up: 250, reset: 50 },
    });
    expect(EMAIL_BUDGET_WINDOW_MS).toBe(DAY_MS);
    expect(EMAIL_BUDGET_POOL_OF).toEqual({
      email_verification: 'sign_up',
      sign_up_notice: 'sign_up',
      password_reset: 'reset',
      password_changed: 'reset',
    });
  });

  it('counts the address first, from the send, then the pool from 00:00 UTC of its day', () => {
    expect(counters('email_verification')).toEqual([
      {
        scope: 'address',
        key: rateLimitKey(HMAC_KEY, 'email-budget', 'address', [FRIEREN]),
        limit: 5,
        freshStart: NOW,
        endedBy: new Date(NOW.getTime() - DAY_MS),
      },
      {
        scope: 'global',
        key: rateLimitKey(HMAC_KEY, 'email-budget', 'global', [
          'sign_up',
          '2026-12-01' as UtcDay,
        ]),
        limit: 250,
        freshStart: new Date('2026-12-01T00:00:00.000Z'),
        endedBy: new Date(NOW.getTime() - DAY_MS),
      },
    ]);
  });

  it('shares one address count across kinds, and keeps the pools apart', () => {
    const [verification, signUpPool] = counters('email_verification');
    const [notice, noticePool] = counters('sign_up_notice');
    const [reset, resetPool] = counters('password_reset');
    expect(notice?.key).toEqual(verification?.key);
    expect(reset?.key).toEqual(verification?.key);
    expect(noticePool?.key).toEqual(signUpPool?.key);
    expect(resetPool).toMatchObject({ scope: 'global', limit: 50 });
    expect(resetPool?.key).not.toEqual(signUpPool?.key);
  });

  it('spends only the reset pool for password_changed (N1 exception)', () => {
    expect(counters('password_changed')).toEqual([
      expect.objectContaining({ scope: 'global', limit: 50 }),
    ]);
  });

  it('starts a new pool row at 00:00 UTC, but keeps the address row', () => {
    const lastMs = counters(
      'email_verification',
      new Date('2026-12-01T23:59:59.999Z'),
    );
    const midnight = counters(
      'email_verification',
      new Date('2026-12-02T00:00:00.000Z'),
    );
    expect(midnight[0]?.key).toEqual(lastMs[0]?.key);
    expect(midnight[1]?.key).not.toEqual(lastMs[1]?.key);
    expect(midnight[1]?.freshStart).toEqual(
      new Date('2026-12-02T00:00:00.000Z'),
    );
  });

  it('never stores the address: every key is a 32-byte digest, apart from any other route', () => {
    for (const { key } of counters('email_verification')) {
      expect(key).toHaveLength(32);
      expect(key.toString('latin1')).not.toContain('frieren');
    }
    expect(counters('email_verification')[0]?.key).not.toEqual(
      rateLimitKey(HMAC_KEY, 'sign-in', 'identifier', [FRIEREN]),
    );
  });

  it('fails on an invalid clock instead of counting under a wrong day', () => {
    expect(utcDayOf(NOW)).toBe('2026-12-01');
    expect(() => counters('email_verification', new Date(Number.NaN))).toThrow(
      RangeError,
    );
  });
});
