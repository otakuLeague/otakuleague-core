import { Injectable } from '@nestjs/common';
import { Clock, Random } from '../common/clock-and-random.module';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import {
  type ClientIpKey,
  perIpHits,
  type RateLimitDecision,
} from './auth-rate-limit-rules';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthSecrets } from './auth-secrets';
import {
  type NormalisedIdentifier,
  normaliseIdentifier,
} from './credential-rules';
import { PasswordHasher } from './password-hasher';
import { SessionService } from './session.service';
import { AUTH_TOKEN_BYTES, hashAuthToken } from './sign-up-rules';

/** A reset link works for one hour from the request that issued it (ADR 0015, ADR 0021). */
export const PASSWORD_RESET_TOKEN_TTL_MS = 3_600_000;

/**
 * ADR 0021 gate c: a request within 15 min of an unused token's `created_at` is swallowed, so the
 * live link survives and the inbox is not flooded. Shorter than the TTL, so a cooled link works.
 */
export const PASSWORD_RESET_COOLDOWN_MS = 900_000;

/** One request's instant and the two times derived from it, as ISO strings for `::timestamptz`. */
interface ResetTokenTimes {
  readonly now: string;
  readonly expiresAt: string;
  /** now - PASSWORD_RESET_COOLDOWN_MS: an unused token created after it cools the request. */
  readonly cooldownCutoff: string;
}

export interface PasswordResetRequestAttempt {
  /** As typed; PasswordResetRequestDto checked its normalised shape, normalised here before the read. */
  readonly email: string;
  readonly ip: ClientIpKey;
}

/**
 * One `accepted` for a confirmed, cooled (unused link under 15 min old), unknown, unconfirmed and
 * stale address and for a closed sender (ADR 0021 P1): no `closed` or `cooled` kind, so the caller
 * cannot tell whether a mail left.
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

export interface PasswordResetConfirmAttempt {
  /** As sent (bounded by PasswordResetConfirmDto); only its SHA-256 is looked up, never logged. */
  readonly token: string;
  /** Sign-up's rules already checked by the DTO; only ever passed to PasswordHasher.hash. */
  readonly newPassword: string;
  readonly ip: ClientIpKey;
}

/**
 * The same one `token_invalid` as check (ADR 0021 "API"). AUTH_BUSY is not a kind: it is thrown by
 * PasswordHasher before the transaction, so nothing is spent.
 */
export type PasswordResetConfirmOutcome =
  | { readonly kind: 'password_changed' }
  | { readonly kind: 'token_invalid' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSeconds: number };

const PASSWORD_CHANGED = { kind: 'password_changed' } as const;

/** Thrown inside the confirm transaction so Prisma rolls it back; caught right outside. */
class TokenInvalidRollback extends Error {}

const rateLimited = (
  decision: Extract<RateLimitDecision, { kind: 'limited' }>,
) => ({
  kind: 'rate_limited' as const,
  retryAfterSeconds: decision.retryAfterSeconds,
});

/** The password reset routes of ADR 0021: request, check and confirm. */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: AuthRateLimiter,
    private readonly secrets: AuthSecrets,
    private readonly mails: AuthEmailDispatcher,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly clock: Clock,
    private readonly random: Random,
  ) {}

  /**
   * POST /auth/password-reset/request (ADR 0021 Decision 1). Order, never reordered: the attempt is
   * counted per IP (then per /48 for IPv6); a closed sender is `accepted` with nothing written; one
   * instant; `normaliseIdentifier`; the token drawn in every branch; one transaction that locks the
   * confirmed account by email, reads whether its unused reset token is under 15 min old (gate c:
   * then nothing is written or sent, the live link survives), else upserts its one reset token (a
   * new hash cancels the older link). Only a confirmed account past its cooldown gets a mail,
   * through `AuthEmailDispatcher` after the answer. A cooled request still spent its IP counter. No
   * hash, no read of `password_hash`, no counter keyed by the email; logs nothing but a failed send
   * (user id only, in the dispatcher). Database errors propagate (503): never a silent pass.
   */
  async requestReset(
    attempt: PasswordResetRequestAttempt,
  ): Promise<PasswordResetRequestOutcome> {
    const decision = await this.limiter.check(
      perIpHits(this.secrets.hmacKey(), 'password-reset-request', attempt.ip),
    );
    if (decision.kind === 'limited') return rateLimited(decision);
    // Decision 4: the same 202 as an open sender, after the counter, before any token is written.
    if (!this.mails.canSend()) return ACCEPTED;
    const instant = this.clock.now().getTime();
    const times: ResetTokenTimes = {
      now: new Date(instant).toISOString(),
      expiresAt: new Date(instant + PASSWORD_RESET_TOKEN_TTL_MS).toISOString(),
      cooldownCutoff: new Date(
        instant - PASSWORD_RESET_COOLDOWN_MS,
      ).toISOString(),
    };
    const email = normaliseIdentifier(attempt.email);
    // Drawn whatever the address, so drawing it is no oracle. The database work still differs: an
    // unknown address skips the cooldown read and the upsert, a cooled one the upsert (ADR 0021 P1).
    const token = this.random.bytes(AUTH_TOKEN_BYTES).toString('base64url');
    const userId = await this.issueResetToken(
      email,
      hashAuthToken(token),
      times,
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
    const decision = await this.countTokenCall(attempt.ip);
    if (decision.kind === 'limited') return rateLimited(decision);
    const userId = await this.findLiveResetToken(
      hashAuthToken(attempt.token),
      this.clock.now().toISOString(),
    );
    return userId === null ? TOKEN_INVALID : LIVE;
  }

  /**
   * POST /auth/password-reset/confirm (ADR 0021 Decision 3). Order, never reordered: the IP under
   * the counter check shares; one instant; check's live-token read, so a dead token is
   * `token_invalid` before any hash (P4); exactly one `PasswordHasher.hash` outside any
   * transaction (AUTH_BUSY is thrown there, nothing spent); then `replacePassword`. The account
   * comes from the token row only. No session. After the COMMIT only (gate b), `password_changed`
   * to the address the user update returned, through the dispatcher after the answer. Never behind
   * `canSend()`: a closed sender must not make a change silent, and stays inert anyway because
   * request writes no token while it is closed. Logs nothing but a failed send (user id only, in
   * the dispatcher); database errors propagate (503), never a 204.
   */
  async confirmReset(
    attempt: PasswordResetConfirmAttempt,
  ): Promise<PasswordResetConfirmOutcome> {
    const decision = await this.countTokenCall(attempt.ip);
    if (decision.kind === 'limited') return rateLimited(decision);
    // One instant per request: the read and the consume judge the same expiry, so a token live
    // when the request began may be consumed after a slow hash (as email verification does).
    const now = this.clock.now().toISOString();
    const tokenHash = hashAuthToken(attempt.token);
    const userId = await this.findLiveResetToken(tokenHash, now);
    if (userId === null) return TOKEN_INVALID;
    const passwordHash = await this.hasher.hash(attempt.newPassword);
    const email = await this.replacePassword(
      userId,
      tokenHash,
      passwordHash,
      now,
    );
    if (email === null) return TOKEN_INVALID;
    this.mails.dispatch({ kind: 'password_changed', to: email }, userId);
    return PASSWORD_CHANGED;
  }

  /** Decision 5: check and confirm share this one counter, 10 per IP per 15 min, /64 only. */
  private countTokenCall(ip: ClientIpKey): Promise<RateLimitDecision> {
    return this.limiter.check(
      perIpHits(this.secrets.hmacKey(), 'password-reset-token', ip),
    );
  }

  /**
   * One READ COMMITTED transaction, locks in the house order app_user, auth_token, auth_session:
   * (1) the new hash, confirmed users only (Decision 7 gate; `email_verified_at` is never
   * written), which locks the user, so a racing confirm waits here and then finds the token used;
   * it returns the stored address, read under that lock, for the mail; (2) the atomic consume,
   * re-checking every liveness predicate at `now` and the owner; (3) `revokeAll` (epoch + 1,
   * sessions deleted; the one writer of `session_epoch` besides sign out everywhere). (1)
   * returning no row or (2) not matching exactly one throws, so the hash of (1) is rolled back.
   * Returns the address once committed, or null when rolled back (`token_invalid`).
   */
  private async replacePassword(
    userId: string,
    tokenHash: Uint8Array<ArrayBuffer>,
    passwordHash: string,
    now: string,
  ): Promise<NormalisedIdentifier | null> {
    try {
      return await this.prisma.$transaction(
        async (tx): Promise<NormalisedIdentifier> => {
          const changed = await tx.$queryRaw<{ email: string }[]>`
            UPDATE app_user SET password_hash = ${passwordHash},
              updated_at = ${now}::timestamptz
            WHERE id = ${userId}::uuid AND email_verified_at IS NOT NULL
            RETURNING email`;
          // By primary key: one row or none.
          const [account] = changed;
          if (account === undefined) throw new TokenInvalidRollback();
          const consumed = await tx.$executeRaw`
            UPDATE auth_token SET used_at = ${now}::timestamptz
            WHERE token_hash = ${tokenHash} AND user_id = ${userId}::uuid
              AND purpose = 'PASSWORD_RESET'::auth_token_purpose
              AND used_at IS NULL AND expires_at > ${now}::timestamptz`;
          if (consumed !== 1) throw new TokenInvalidRollback();
          await this.sessions.revokeAll(userId, tx);
          // Stored as normaliseIdentifier output by sign-up (lower case also by an SQL CHECK), so
          // this changes nothing: it only types the address.
          return normaliseIdentifier(account.email);
        },
        // Explicit: revokeAll and the lock wait above rely on READ COMMITTED re-reading the row.
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (error) {
      if (error instanceof TokenInvalidRollback) return null;
      throw error;
    }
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
   * Three statements, locks in the order app_user, auth_token (sign-up's, resend's and the
   * cleanup's order). The user lock makes a racing cleanup or account change that commits first
   * win: READ COMMITTED re-checks the WHERE on the new row version. The cooldown read (gate c) is a
   * plain indexed read after that lock and never locks the token row. The upsert overwrites hash
   * and times (`created_at` too, which restarts the cooldown) and clears `used_at`, so one row per
   * account remains and the older link dies; it never names `binding_hash` (NULL: a reset token
   * has no binding, an SQL CHECK says so). Returns the user id, or null when no confirmed account
   * has this address or its unused token is cooling down (nothing written then).
   */
  private async issueResetToken(
    email: NormalisedIdentifier,
    tokenHash: Uint8Array<ArrayBuffer>,
    times: ResetTokenTimes,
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
        // Gate c. Its own statement, never a join in the read above: after a lock wait READ
        // COMMITTED re-reads only the locked row, so the join would miss the token a request queued
        // ahead of this one just committed. A new statement takes a new snapshot and sees it.
        const [cooling] = await tx.$queryRaw<{ cooling: number }[]>`
        SELECT 1 AS cooling FROM auth_token
        WHERE user_id = ${account.id}::uuid AND purpose = 'PASSWORD_RESET'::auth_token_purpose
          AND used_at IS NULL AND created_at > ${times.cooldownCutoff}::timestamptz`;
        if (cooling !== undefined) return null;
        await tx.$executeRaw`
        INSERT INTO auth_token (token_hash, purpose, user_id, created_at, expires_at)
        VALUES (${tokenHash}::bytea, 'PASSWORD_RESET'::auth_token_purpose, ${account.id}::uuid,
          ${times.now}::timestamptz, ${times.expiresAt}::timestamptz)
        ON CONFLICT (user_id, purpose) DO UPDATE SET token_hash = EXCLUDED.token_hash,
          created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at, used_at = NULL`;
        return account.id;
      },
      // Explicit: the lock wait above relies on READ COMMITTED re-reading the row.
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}
