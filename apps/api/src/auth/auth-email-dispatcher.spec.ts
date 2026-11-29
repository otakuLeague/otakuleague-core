import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthEmailDispatcher,
  sendFailureWarning,
} from './auth-email-dispatcher';
import { normaliseIdentifier } from './credential-rules';
import { type AuthEmail, EmailSender } from './email-sender';
import { SmtpSendError } from './loopback-smtp-email-sender';

const RESET: AuthEmail = {
  kind: 'password_reset',
  to: normaliseIdentifier('frieren@example.test'),
  username: 'Frieren',
  token: 'fake-reset-token',
};
const NOTICE: AuthEmail = {
  kind: 'sign_up_notice',
  to: normaliseIdentifier('himmel@example.test'),
};

/** Records every send; `outcome` decides how each one ends. */
class ScriptedEmailSender extends EmailSender {
  readonly sent: AuthEmail[] = [];
  open = true;
  outcome: () => Promise<void> = () => Promise.resolve();

  canSend(): boolean {
    return this.open;
  }

  send(email: AuthEmail): Promise<void> {
    this.sent.push(email);
    return this.outcome();
  }
}

function setUp(): {
  mailer: ScriptedEmailSender;
  dispatcher: AuthEmailDispatcher;
} {
  const mailer = new ScriptedEmailSender();
  return { mailer, dispatcher: new AuthEmailDispatcher(mailer) };
}

const silencedWarn = () =>
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AuthEmailDispatcher', () => {
  it('answers canSend from the sender, closed included', () => {
    const { mailer, dispatcher } = setUp();
    expect(dispatcher.canSend()).toBe(true);

    mailer.open = false;

    expect(dispatcher.canSend()).toBe(false);
  });

  it('sends after the current turn of the event loop, never during the dispatching call', async () => {
    const { mailer, dispatcher } = setUp();

    dispatcher.dispatch(RESET, 'user-1');
    await Promise.resolve();

    expect(mailer.sent).toEqual([]);
    await dispatcher.settle();
    expect(mailer.sent).toEqual([RESET]);
  });

  it.each([
    [
      'a rejected send',
      () =>
        Promise.reject(
          new Error(
            'fake failure for frieren@example.test token=fake-reset-token',
          ),
        ),
    ],
    [
      'a synchronous throw',
      () => {
        throw new Error('fake failure for frieren@example.test');
      },
    ],
  ])(
    'turns %s into one warning with the kind and user id only, and never rejects',
    async (_, outcome: () => Promise<void>) => {
      const { mailer, dispatcher } = setUp();
      mailer.outcome = outcome;
      const warn = silencedWarn();

      dispatcher.dispatch(RESET, 'user-1');
      await dispatcher.settle();

      expect(warn).toHaveBeenCalledTimes(1);
      const line = JSON.stringify(warn.mock.calls);
      expect(line).toContain('password_reset');
      expect(line).toContain('user-1');
      expect(line).not.toContain('frieren');
      expect(line).not.toContain('fake-reset-token');
    },
  );

  it('survives a throwing logger without an unhandled rejection', async () => {
    const { mailer, dispatcher } = setUp();
    mailer.outcome = () => Promise.reject(new Error('fake failure'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
      throw new Error('fake logger failure');
    });

    dispatcher.dispatch(RESET, 'user-1');

    await expect(dispatcher.settle()).resolves.toBeUndefined();
  });

  it('waits on shutdown for every send, one started while it waits included', async () => {
    const { mailer, dispatcher } = setUp();
    let release = (): void => undefined;
    mailer.outcome = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    let destroyed = false;

    dispatcher.dispatch(RESET, 'user-1');
    const destroying = dispatcher.onModuleDestroy().then(() => {
      destroyed = true;
    });
    await vi.waitFor(() => {
      expect(mailer.sent).toHaveLength(1);
    });
    expect(destroyed).toBe(false);
    mailer.outcome = () => Promise.resolve();
    dispatcher.dispatch(NOTICE, null);
    release();
    await destroying;

    expect(destroyed).toBe(true);
    expect(mailer.sent).toEqual([RESET, NOTICE]);
  });
});

describe('sendFailureWarning', () => {
  it('appends the safe SMTP reason: step and reply code only', () => {
    expect(
      sendFailureWarning(
        'email_verification',
        'user-1',
        new SmtpSendError({
          kind: 'unexpected_reply',
          step: 'rcpt_to',
          code: 550,
        }),
      ),
    ).toBe(
      'Sending the email_verification email to user user-1 failed (SMTP rcpt_to failed with reply 550); not retried.',
    );
  });

  it('never appends any other error, which can quote the address or the token', () => {
    const reason = new Error('fake failure for frieren@example.test token=abc');

    expect(sendFailureWarning('sign_up_notice', null, reason)).toBe(
      'Sending the sign_up_notice email to a registered account failed; not retried.',
    );
  });
});
