import type { Clock, Random } from '../common/clock-and-random.module';
import { type EnvironmentVariables, isHttpUrl } from '../config/environment';
import type { NormalisedIdentifier } from './credential-rules';
import { LoopbackSmtpEmailSender } from './loopback-smtp-email-sender';

/** A message the auth routes send; never stored (ADR 0020). `to` is the stored, normalised address. */
export type AuthEmail =
  | {
      readonly kind: 'email_verification';
      readonly to: NormalisedIdentifier;
      readonly username: string;
      readonly token: string;
    }
  /** Someone signed up with the address of a registered account: its owner is told, nothing changes. */
  | { readonly kind: 'sign_up_notice'; readonly to: NormalisedIdentifier }
  /**
   * A reset link for the account of `to` (ADR 0021): the token alone sets a new password. No
   * username (amended 2026-11-29): the mail needs none, and it is the one member-chosen string.
   */
  | {
      readonly kind: 'password_reset';
      readonly to: NormalisedIdentifier;
      readonly token: string;
    }
  /**
   * After a reset confirm the API saw commit (ADR 0021 gate b), to the account's stored address: a
   * mailbox reader who took the account cannot do it silently. No token, link, username, IP or time.
   */
  | { readonly kind: 'password_changed'; readonly to: NormalisedIdentifier };

/** Where auth mail leaves the API. A provider adapter (the email slice) is the only caller of its API. */
export abstract class EmailSender {
  /** False when nothing can deliver mail: sign-up then answers 403 SIGN_UP_CLOSED before any write (ADR 0020 N5). */
  abstract canSend(): boolean;
  abstract send(email: AuthEmail): Promise<void>;
}

/** Starts every console line, so a developer can grep for it. */
export const CONSOLE_EMAIL_PREFIX = 'Auth email (console sender, local only): ';

/**
 * Development and test only (emailSenderFor). Writes one JSON line, address and token included,
 * to stdout, straight, not through the Logger, whose redaction would mask the token a developer
 * needs to confirm: the one recorded exception to "no secret or address in a log" (ADR 0020).
 * JSON escapes any control character.
 */
export class ConsoleEmailSender extends EmailSender {
  canSend(): boolean {
    return true;
  }

  send(email: AuthEmail): Promise<void> {
    process.stdout.write(`${CONSOLE_EMAIL_PREFIX}${JSON.stringify(email)}\n`);
    return Promise.resolve();
  }
}

/**
 * No provider: sign-up stays closed (403 SIGN_UP_CLOSED) and a reset request writes no token.
 * Reached one way only: a reset confirm whose link was mailed before a restart closed the sender
 * sends `password_changed` here without asking canSend(); it refuses, one warning in the dispatcher.
 */
export class ClosedEmailSender extends EmailSender {
  canSend(): boolean {
    return false;
  }

  send(): Promise<void> {
    return Promise.reject(new Error('No email provider is configured'));
  }
}

export interface EmailSenderSettings {
  readonly nodeEnv: EnvironmentVariables['NODE_ENV'];
  readonly provider: EnvironmentVariables['EMAIL_PROVIDER'];
  readonly smtpPort: number;
  readonly webPublicUrl: string | undefined;
}

/**
 * An allowlist, like debugRoutesEnabled: Mailpit only for development with EMAIL_PROVIDER=smtp
 * (OTA-186), the console for the rest of development and all of test. Production, and any
 * environment added later, get the closed sender whatever the provider (ADR 0020 N5). smtp without
 * an http(s) WEB_PUBLIC_URL (boot validation refuses it) stays closed too, never a silent console.
 */
export function emailSenderFor(
  settings: EmailSenderSettings,
  clock: Clock,
  random: Random,
): EmailSender {
  const { nodeEnv, provider, smtpPort, webPublicUrl } = settings;
  if (nodeEnv === 'development' && provider === 'smtp') {
    return typeof webPublicUrl === 'string' && isHttpUrl(webPublicUrl)
      ? new LoopbackSmtpEmailSender(
          { port: smtpPort, webPublicUrl },
          clock,
          random,
        )
      : new ClosedEmailSender();
  }
  return nodeEnv === 'development' || nodeEnv === 'test'
    ? new ConsoleEmailSender()
    : new ClosedEmailSender();
}
