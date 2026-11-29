import { Injectable } from '@nestjs/common';
import { Clock, Random } from '../common/clock-and-random.module';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import { type ClientIpKey, perIpHits } from './auth-rate-limit-rules';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthSecrets } from './auth-secrets';
import {
  type NormalisedIdentifier,
  normaliseIdentifier,
} from './credential-rules';
import { AUTH_TOKEN_BYTES, hashAuthToken } from './sign-up-rules';

/** A reset link works for one hour from the request that issued it (ADR 0015, ADR 0021). */
export const PASSWORD_RESET_TOKEN_TTL_MS = 3_600_000;

export interface PasswordResetRequestAttempt {
  /** As typed; PasswordResetRequestDto checked its normalised shape, normalised here before the read. */
  readonly email: string;
  readonly ip: ClientIpKey;
}

/**
 * One `accepted` for a confirmed, unknown, unconfirmed and stale address and for a closed sender
 * (ADR 0021 P1): no `closed` kind, so the caller cannot tell whether a mail left.
 */
export type PasswordResetRequestOutcome =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSeconds: number };

const ACCEPTED = { kind: 'accepted' } as const;

export interface PasswordResetCheckAttempt {
  /** As sent (bounded by PasswordResetCheckDto); only its SHA-256 is looked up, never logged. */
  readonly token: string;
  readonly ip: ClientIpKey;
}

/**
 * One `token_invalid` for an unknown, malformed, used, expired or replaced token and for one whose
 * account is unconfirmed (ADR 0021 "API", Decision 7 gate): the caller never learns which.
 */
export type PasswordResetCheckOutcome =
  | { readonly kind: 'live' }
  | { readonly kind: 'token_invalid' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSeconds: number };

const LIVE = { kind: 'live' } as const;
const TOKEN_INVALID = { kind: 'token_invalid' } as const;

/** The password reset routes of ADR 0021: request and check (confirm comes in slice 1d). */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: AuthRateLimiter,
    private readonly secrets: AuthSecrets,
    private readonly mails: AuthEmailDispatcher,
    private readonly clock: Clock,
    private readonly random: Random,
  ) {}

  /**
   * POST /auth/password-reset/request (ADR 0021 Decision 1). Order, never reordered: the attempt is
   * counted per IP (then per /48 for IPv6); a closed sender is `accepted` with nothing written; one
   * instant; `normaliseIdentifier`; the token drawn in every branch; one transaction that locks the
   * confirmed account by email and upserts its one reset token (a new hash cancels the older link).
   * Only a confirmed account gets a mail, through `AuthEmailDispatcher` after the answer. No hash,
   * no read of `password_hash`, no counter keyed by the email; logs nothing but a failed send (user
   * id only, in the dispatcher). Database errors propagate (503): never a silent pass.
   */
  async requestReset(
    attempt: PasswordResetRequestAttempt,
  ): Promise<PasswordResetRequestOutcome> {
    const decision = await this.limiter.check(
      perIpHits(this.secrets.hmacKey(), 'password-reset-request', attempt.ip),
    );
    if (decision.kind === 'limited') {
      return {
        kind: 'rate_limited',
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
    // Decision 4: the same 202 as an open sender, after the counter, before any token is written.
    if (!this.mails.canSend()) return ACCEPTED;
    const instant = this.clock.now();
    const now = instant.toISOString();
    const expiresAt = new Date(
      instant.getTime() + PASSWORD_RESET_TOKEN_TTL_MS,
    ).toISOString();
    const email = normaliseIdentifier(attempt.email);
    // Drawn whatever the address: the silent cases cost what the known one costs, bar one upsert.
    const token = this.random.bytes(AUTH_TOKEN_BYTES).toString('base64url');
    const userId = await this.issueResetToken(
      email,
      hashAuthToken(token),
      now,
      expiresAt,
    );
    if (userId !== null) {
      // The read matched `email = <this value>`, so it is the stored address.
      this.mails.dispatch({ kind: 'password_reset', to: email, token }, userId);
    }
    return ACCEPTED;
  }

  /**
   * POST /auth/password-reset/check (ADR 0021 Decision 2): the IP is counted under the
   * `password-reset-token` key confirm shares, then one live-token read at this request's instant.
   * Spends nothing: no lock, no transaction, no hash, no write but the counter. Logs nothing.
   * Database errors propagate (503), never a 204.
   */
  async checkToken(
    attempt: PasswordResetCheckAttempt,
  ): Promise<PasswordResetCheckOutcome> {
    const decision = await this.limiter.check(
      perIpHits(this.secrets.hmacKey(), 'password-reset-token', attempt.ip),
    );
    if (decision.kind === 'limited') {
      return {
        kind: 'rate_limited',
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
    const userId = await this.findLiveResetToken(
      hashAuthToken(attempt.token),
      this.clock.now().toISOString(),
    );
    return userId === null ? TOKEN_INVALID : LIVE;
  }

  /**
   * The read check and confirm share (Decisions 2 and 3): one statement on the token's primary key
   * joined to its user. Live means purpose PASSWORD_RESET, unused, unexpired at `now` (dead at
   * exactly `expires_at`, created_at + 1 h) and a confirmed user (Decision 7 gate). The digest is
   * matched by the index, never compared in code. Returns the user id, or null.
   */
  private async findLiveResetToken(
    tokenHash: Uint8Array<ArrayBuffer>,
    now: string,
  ): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<{ userId: string }[]>`
      SELECT t.user_id::text AS "userId"
      FROM auth_token t JOIN app_user u ON u.id = t.user_id
      WHERE t.token_hash = ${tokenHash}
        AND t.purpose = 'PASSWORD_RESET'::auth_token_purpose
        AND t.used_at IS NULL AND t.expires_at > ${now}::timestamptz
        AND u.email_verified_at IS NOT NULL`;
    return row?.userId ?? null;
  }

  /**
   * Two statements, locks in the order app_user, auth_token (sign-up's, resend's and the
   * cleanup's order). The user lock makes a racing cleanup or account change that commits first
   * win: READ COMMITTED re-checks the WHERE on the new row version. The upsert overwrites hash and
   * times and clears `used_at`, so one row per account remains and the older link dies; it never
   * names `binding_hash` (NULL: a reset token has no binding, an SQL CHECK says so). Returns the
   * user id, or null when no confirmed account has this address.
   */
  private async issueResetToken(
    email: NormalisedIdentifier,
    tokenHash: Uint8Array<ArrayBuffer>,
    now: string,
    expiresAt: string,
  ): Promise<string | null> {
    return this.prisma.$transaction(
      async (tx): Promise<string | null> => {
        // ADR 0021 Decision 7 gate: an unconfirmed account is unknown. A stale one is unconfirmed
        // by definition, so this predicate covers it too.
        const [account] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app_user
        WHERE email = ${email} AND email_verified_at IS NOT NULL
        FOR UPDATE`;
        if (account === undefined) return null;
        await tx.$executeRaw`
        INSERT INTO auth_token (token_hash, purpose, user_id, created_at, expires_at)
        VALUES (${tokenHash}::bytea, 'PASSWORD_RESET'::auth_token_purpose, ${account.id}::uuid,
          ${now}::timestamptz, ${expiresAt}::timestamptz)
        ON CONFLICT (user_id, purpose) DO UPDATE SET token_hash = EXCLUDED.token_hash,
          created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at, used_at = NULL`;
        return account.id;
      },
      // Explicit: the lock wait above relies on READ COMMITTED re-reading the row.
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}
