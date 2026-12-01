import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { captureEmailBudgetExhausted } from '../observability/sentry';
import { AuthSecrets } from './auth-secrets';
import {
  EMAIL_BUDGET_POOL_OF,
  type EmailBudgetCounter,
  type EmailBudgetPool,
  type EmailBudgetScope,
  type EmailBudgetSpend,
  emailBudgetCounters,
  type UtcDay,
  utcDayOf,
} from './email-budget-rules';

export type EmailBudgetDecision =
  | { readonly kind: 'spent' }
  | { readonly kind: 'refused'; readonly scope: EmailBudgetScope };

/** Where a used-up pool is reported besides the log: Sentry in the app, a fake in tests. */
export abstract class EmailBudgetAlerts {
  abstract poolExhausted(pool: EmailBudgetPool): void;
}

@Injectable()
export class SentryEmailBudgetAlerts extends EmailBudgetAlerts {
  poolExhausted(pool: EmailBudgetPool): void {
    captureEmailBudgetExhausted(pool);
  }
}

const SPENT = { kind: 'spent' } as const;

/**
 * The auth email budget (ADR 0020 Addendum OTA-225): counted in `auth_rate_limit`, inside the
 * token transaction of the route that writes the token the mail carries, so a refused send
 * leaves the stored token as it was. The dispatcher never counts.
 */
@Injectable()
export class EmailBudget {
  private readonly logger = new Logger(EmailBudget.name);
  /** The UTC day of each pool's last Sentry alert from this process. */
  private readonly alerted = new Map<EmailBudgetPool, UtcDay>();

  constructor(
    private readonly secrets: AuthSecrets,
    private readonly alerts: EmailBudgetAlerts,
  ) {}

  /**
   * Call after the account lock and before the token upsert. Counts the address, then the pool;
   * a refusal stops there and the caller must roll its whole transaction back (which also
   * returns a count this call spent). Each upsert locks its counter until the caller commits,
   * so concurrent sends never pass a limit (N3). Database errors propagate (503): never a pass.
   */
  async spend(
    tx: Prisma.TransactionClient,
    spend: EmailBudgetSpend,
  ): Promise<EmailBudgetDecision> {
    for (const counter of emailBudgetCounters(this.secrets.hmacKey(), spend)) {
      if (!(await this.count(tx, counter))) {
        this.warnRefused(spend, counter.scope);
        return { kind: 'refused', scope: counter.scope };
      }
    }
    return SPENT;
  }

  /**
   * One statement: adds 1 only while under the limit, or starts a new window at count 1 once
   * the stored one ended (both CASEs read the row as it was). No row back is a refusal. Times go
   * in as ISO `::timestamptz`, as AuthRateLimiter's do.
   */
  private async count(
    tx: Prisma.TransactionClient,
    counter: EmailBudgetCounter,
  ): Promise<boolean> {
    const fresh = counter.freshStart.toISOString();
    const ended = counter.endedBy.toISOString();
    const rows = await tx.$queryRaw<{ count: number }[]>`
      INSERT INTO auth_rate_limit AS budget (key, window_start, count)
      VALUES (${counter.key}, ${fresh}::timestamptz, 1)
      ON CONFLICT (key) DO UPDATE SET
        window_start = CASE WHEN budget.window_start <= ${ended}::timestamptz
          THEN ${fresh}::timestamptz ELSE budget.window_start END,
        count = CASE WHEN budget.window_start <= ${ended}::timestamptz
          THEN 1 ELSE budget.count + 1 END
      WHERE budget.window_start <= ${ended}::timestamptz
        OR budget.count < ${counter.limit}::int
      RETURNING count`;
    return rows.length === 1;
  }

  /**
   * The kind and the scope only, never the address or a user id. A global refusal also alerts
   * Sentry with the pool, once per pool per UTC day per process: an attacker spamming one inbox
   * (address scope) must not be able to burn the Sentry quota.
   */
  private warnRefused(
    { kind, now }: EmailBudgetSpend,
    scope: EmailBudgetScope,
  ): void {
    this.logger.warn(
      `The email budget refused a ${kind} email (scope ${scope}); nothing was sent.`,
    );
    if (scope !== 'global') return;
    const pool = EMAIL_BUDGET_POOL_OF[kind];
    const day = utcDayOf(now);
    if (this.alerted.get(pool) === day) return;
    this.alerted.set(pool, day);
    this.alerts.poolExhausted(pool);
  }
}
