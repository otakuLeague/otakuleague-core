import { Injectable } from '@nestjs/common';
import { Clock } from '../common/clock-and-random.module';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthEmailDispatcher } from './auth-email-dispatcher';
import { accountHits, type ClientIpKey } from './auth-rate-limit-rules';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthSecrets } from './auth-secrets';
import {
  type NormalisedIdentifier,
  normaliseIdentifier,
} from './credential-rules';
import { PasswordHasher } from './password-hasher';
import { type IssuedSession, SessionService } from './session.service';

export interface PasswordChangeAttempt {
  /** From the session SessionGuard resolved, never from the request. */
  readonly userId: string;
  /** The user epoch that session was resolved with: the change commits only while it still holds. */
  readonly sessionEpoch: number;
  readonly ip: ClientIpKey;
  /** Bounded by ChangePasswordDto; only ever passed to PasswordHasher.verify, never logged. */
  readonly currentPassword: string;
  /** Under sign-up's rules (ChangePasswordDto); only ever passed to PasswordHasher.hash. */
  readonly newPassword: string;
}

/**
 * `session_ended`: a reset, a sign out everywhere or another change committed first, so the asking
 * session is already revoked. AUTH_BUSY is not a kind: PasswordHasher throws it before any write.
 */
export type PasswordChangeOutcome =
  | ({ readonly kind: 'changed' } & IssuedSession)
  | { readonly kind: 'wrong_password' }
  | { readonly kind: 'session_ended' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSeconds: number };

const WRONG_PASSWORD = { kind: 'wrong_password' } as const;
const SESSION_ENDED = { kind: 'session_ended' } as const;

/** Thrown inside the transaction so Prisma rolls it back; caught right outside. */
class SessionEndedRollback extends Error {}

interface CommittedChange {
  readonly email: NormalisedIdentifier;
  readonly session: IssuedSession;
}

/** POST /me/password (ADR 0015 Addendum Settings, Decisions 5 to 7). */
@Injectable()
export class PasswordChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: AuthRateLimiter,
    private readonly secrets: AuthSecrets,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly mails: AuthEmailDispatcher,
    private readonly clock: Clock,
  ) {}

  /**
   * Order, never reordered: the attempt is counted per IP then per account, right or wrong, before
   * any read or hash; one read of the stored hash (an epoch already raised is `session_ended` with
   * no hash); exactly one `verify`; exactly one `hash` outside any transaction (AUTH_BUSY thrown
   * there, nothing written); then `replacePassword`. After the COMMIT only, `password_changed` to
   * the address read under the user lock. No counter is reset on success. Logs nothing; database
   * errors propagate (503, rolled back).
   */
  async changePassword(
    attempt: PasswordChangeAttempt,
  ): Promise<PasswordChangeOutcome> {
    const decision = await this.limiter.check(
      accountHits(
        this.secrets.hmacKey(),
        'password-change',
        attempt.ip,
        attempt.userId,
      ),
    );
    if (decision.kind === 'limited') {
      return {
        kind: 'rate_limited',
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
    const account = await this.prisma.user.findUnique({
      where: { id: attempt.userId },
      select: { passwordHash: true, sessionEpoch: true },
    });
    if (account === null || account.sessionEpoch !== attempt.sessionEpoch) {
      return SESSION_ENDED;
    }
    const check = await this.hasher.verify(
      attempt.currentPassword,
      account.passwordHash,
    );
    if (check !== 'match') return WRONG_PASSWORD;
    const passwordHash = await this.hasher.hash(attempt.newPassword);
    const committed = await this.replacePassword(attempt, passwordHash);
    if (committed === null) return SESSION_ENDED;
    this.mails.dispatch(
      { kind: 'password_changed', to: committed.email },
      attempt.userId,
    );
    return { kind: 'changed', ...committed.session };
  }

  /**
   * One READ COMMITTED transaction, locks in the house order app_user, auth_session: (1) the new
   * hash, only while `session_epoch` is still the asking session's (after a lock wait READ
   * COMMITTED re-checks it on the new row, so a reset, a sign out everywhere or a parallel change
   * that committed first leaves no row); (2) `revokeAll` (epoch + 1, every session deleted, the
   * asking one included), which returns the raised epoch; (3) the one new session at that epoch.
   * (1) returning no row throws, so nothing is written. Returns the stored address and the session once committed, or
   * null when rolled back.
   */
  private async replacePassword(
    attempt: PasswordChangeAttempt,
    passwordHash: string,
  ): Promise<CommittedChange | null> {
    const now = this.clock.now().toISOString();
    try {
      return await this.prisma.$transaction(
        async (tx): Promise<CommittedChange> => {
          const [account] = await tx.$queryRaw<{ email: string }[]>`
            UPDATE app_user SET password_hash = ${passwordHash},
              updated_at = ${now}::timestamptz
            WHERE id = ${attempt.userId}::uuid
              AND session_epoch = ${attempt.sessionEpoch}
              AND email_verified_at IS NOT NULL
            RETURNING email`;
          if (account === undefined) throw new SessionEndedRollback();
          const sessionEpoch = await this.sessions.revokeAll(
            attempt.userId,
            tx,
          );
          // (1) holds the row lock on this primary key, so the row is there: never null here.
          if (sessionEpoch === null) throw new SessionEndedRollback();
          const session = await this.sessions.create(
            { userId: attempt.userId, sessionEpoch },
            tx,
          );
          // Stored as normaliseIdentifier output by sign-up: this only types the address.
          return { email: normaliseIdentifier(account.email), session };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (error) {
      if (error instanceof SessionEndedRollback) return null;
      throw error;
    }
  }
}
