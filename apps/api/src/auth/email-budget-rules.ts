import type { KeyObject } from 'node:crypto';
import {
  RATE_LIMIT_LONGEST_WINDOW_MS,
  type RateLimitKey,
  rateLimitKey,
} from './auth-rate-limit-rules';
import type { NormalisedIdentifier } from './credential-rules';
import type { AuthEmail } from './email-sender';

/** A share of the global daily cap (ADR 0020 Addendum OTA-225, N2). */
export type EmailBudgetPool = 'sign_up' | 'reset';

/** Which count refused a send: the address's 24 h count, or its pool's UTC-day count. */
export type EmailBudgetScope = 'address' | 'global';

/** ADR 0020 Addendum (OTA-225) N1 and N2; a test pins these numbers. */
export const EMAIL_BUDGET_LIMITS = {
  /** Auth mails per address per 24 h, every kind but `password_changed` (ADR 0015). */
  address: 5,
  /** Mails per pool per UTC day, 300 in all: a sign-up flood never uses up the reset mail. */
  pools: { sign_up: 250, reset: 50 },
} as const satisfies {
  address: number;
  pools: Record<EmailBudgetPool, number>;
};

/** Every mail kind draws on one pool: a new kind does not compile until it has one. */
export const EMAIL_BUDGET_POOL_OF = {
  email_verification: 'sign_up',
  sign_up_notice: 'sign_up',
  password_reset: 'reset',
  password_changed: 'reset',
} as const satisfies Record<AuthEmail['kind'], EmailBudgetPool>;

/** A counter's window has ended once it started this long ago: the auth cleanup's cutoff too. */
export const EMAIL_BUDGET_WINDOW_MS = RATE_LIMIT_LONGEST_WINDOW_MS;

declare const utcDayBrand: unique symbol;

/** A UTC calendar date, `YYYY-MM-DD`, in a pool's key: each day counts in a new row. */
export type UtcDay = string & { readonly [utcDayBrand]: true };

/** Throws on an invalid date, so a broken clock fails the request instead of counting short. */
export function utcDayOf(instant: Date): UtcDay {
  return instant.toISOString().slice(0, 10) as UtcDay;
}

/** One send to spend: what is sent, to which stored address, at the request's one instant. */
export interface EmailBudgetSpend {
  readonly kind: AuthEmail['kind'];
  readonly address: NormalisedIdentifier;
  readonly now: Date;
}

/** One count a send spends, and the window its conditional upsert applies. */
export interface EmailBudgetCounter {
  readonly scope: EmailBudgetScope;
  readonly key: RateLimitKey;
  readonly limit: number;
  /** Where a new window starts: the send itself (address) or 00:00 UTC of its day (global). */
  readonly freshStart: Date;
  /** A stored window that started at or before this instant has ended. */
  readonly endedBy: Date;
}

/**
 * A send's counters in lock order: its address (fixed 24 h from the first send; never for
 * `password_changed`, N1), then its kind's pool for the UTC day of the send. Keys are HMACs
 * under the route `email-budget`, so the table never stores the address.
 */
export function emailBudgetCounters(
  hmacKey: KeyObject,
  { kind, address, now }: EmailBudgetSpend,
): readonly EmailBudgetCounter[] {
  const day = utcDayOf(now);
  const pool = EMAIL_BUDGET_POOL_OF[kind];
  const endedBy = new Date(now.getTime() - EMAIL_BUDGET_WINDOW_MS);
  const global: EmailBudgetCounter = {
    scope: 'global',
    key: rateLimitKey(hmacKey, 'email-budget', 'global', [pool, day]),
    limit: EMAIL_BUDGET_LIMITS.pools[pool],
    freshStart: new Date(`${day}T00:00:00.000Z`),
    endedBy,
  };
  if (kind === 'password_changed') return [global];
  return [
    {
      scope: 'address',
      key: rateLimitKey(hmacKey, 'email-budget', 'address', [address]),
      limit: EMAIL_BUDGET_LIMITS.address,
      freshStart: now,
      endedBy,
    },
    global,
  ];
}
