import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type AuthEmail, EmailSender } from './email-sender';
import { SmtpSendError } from './loopback-smtp-email-sender';

/**
 * The kind and the user id only: never the address, the token or a provider's error, which can
 * quote them. An `SmtpSendError` message is safe by construction (step and reply code only).
 */
export function sendFailureWarning(
  kind: AuthEmail['kind'],
  userId: string | null,
  reason: unknown,
): string {
  const owner = userId === null ? 'a registered account' : `user ${userId}`;
  const cause = reason instanceof SmtpSendError ? ` (${reason.message})` : '';
  return `Sending the ${kind} email to ${owner} failed${cause}; not retried.`;
}

/**
 * The one place auth mail is sent (ADR 0021 Decision 6), and the only holder of `EmailSender`.
 * Mail leaves after the answer, never awaited; a failed send is one warning with the kind and the
 * user id only. No retry, no outbox.
 */
@Injectable()
export class AuthEmailDispatcher implements OnModuleDestroy {
  private readonly logger = new Logger(AuthEmailDispatcher.name);
  private readonly sending = new Set<Promise<void>>();

  constructor(private readonly mailer: EmailSender) {}

  /**
   * False when nothing can deliver mail: the routes then refuse or stay silent before any write
   * (ADR 0020 N5). Reset confirm never asks: it dispatches `password_changed` regardless (ADR 0021
   * gate b), so a per-kind rule for that kind belongs in `dispatch` or the adapter's `send`.
   */
  canSend(): boolean {
    return this.mailer.canSend();
  }

  /**
   * Not awaited by the caller; never rejects. `setImmediate` starts the send after this turn of
   * the event loop, so after the answer is written. A synchronous throw in `send` is caught too.
   */
  dispatch(email: AuthEmail, userId: string | null): void {
    const sending: Promise<void> = new Promise<void>((resolve) => {
      setImmediate(resolve);
    })
      .then(() => this.mailer.send(email))
      .catch((reason: unknown) => {
        this.warnSendFailed(email, userId, reason);
      })
      .finally(() => {
        this.sending.delete(sending);
      });
    this.sending.add(sending);
  }

  /** Waits for every send in progress. */
  async settle(): Promise<void> {
    while (this.sending.size > 0) {
      await Promise.allSettled([...this.sending]);
    }
  }

  /** Background work must not outlive the module. */
  async onModuleDestroy(): Promise<void> {
    await this.settle();
  }

  private warnSendFailed(
    email: AuthEmail,
    userId: string | null,
    reason: unknown,
  ): void {
    try {
      this.logger.warn(sendFailureWarning(email.kind, userId, reason));
    } catch {
      // A failing logger must not become an unhandled rejection.
    }
  }
}
