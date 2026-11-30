import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, SequentialRandom } from '../testing/test-app';
import { normaliseIdentifier } from './credential-rules';
import {
  type AuthEmail,
  ClosedEmailSender,
  CONSOLE_EMAIL_PREFIX,
  ConsoleEmailSender,
  type EmailSenderSettings,
  emailSenderFor,
} from './email-sender';
import { LoopbackSmtpEmailSender } from './loopback-smtp-email-sender';

const VERIFICATION: AuthEmail = {
  kind: 'email_verification',
  to: normaliseIdentifier('frieren@example.test'),
  username: 'Frieren',
  token: 'fake-verification-token-'.padEnd(43, 'A'),
};

describe('emailSenderFor', () => {
  const clock = new FixedClock(new Date('2026-11-29T12:00:00Z'));
  const random = new SequentialRandom();
  const senderFor = (
    nodeEnv: EmailSenderSettings['nodeEnv'],
    provider: EmailSenderSettings['provider'],
  ) =>
    emailSenderFor(
      {
        nodeEnv,
        provider,
        smtpPort: 1025,
        webPublicUrl: 'http://localhost:3000',
      },
      clock,
      random,
    );

  // Every provider value against every NODE_ENV: only development + smtp reaches Mailpit.
  it.each([
    ['development', undefined, ConsoleEmailSender],
    ['development', 'console', ConsoleEmailSender],
    ['development', 'smtp', LoopbackSmtpEmailSender],
    ['test', undefined, ConsoleEmailSender],
    ['test', 'console', ConsoleEmailSender],
    ['test', 'smtp', ConsoleEmailSender],
    ['production', undefined, ClosedEmailSender],
    ['production', 'console', ClosedEmailSender],
    ['production', 'smtp', ClosedEmailSender],
  ] as const)(
    'picks the sender for %s with EMAIL_PROVIDER %s',
    (nodeEnv, provider, expected) => {
      expect(senderFor(nodeEnv, provider)).toBeInstanceOf(expected);
    },
  );

  it.each([undefined, 'console', 'smtp'] as const)(
    'never lets production send, with EMAIL_PROVIDER %s: sign-up stays closed (ADR 0020 N5), and password_changed, sent without canSend(), is refused',
    async (provider) => {
      const sender = senderFor('production', provider);

      expect(sender.canSend()).toBe(false);
      expect(sender).not.toBeInstanceOf(ConsoleEmailSender);
      expect(sender).not.toBeInstanceOf(LoopbackSmtpEmailSender);
      await expect(
        sender.send({
          kind: 'password_changed',
          to: normaliseIdentifier('member1@example.test'),
        }),
      ).rejects.toThrow();
    },
  );

  it.each([
    ['development', undefined],
    ['development', 'console'],
    ['development', 'smtp'],
    ['test', 'smtp'],
  ] as const)('can send in %s with EMAIL_PROVIDER %s', (nodeEnv, provider) => {
    expect(senderFor(nodeEnv, provider).canSend()).toBe(true);
  });

  it.each([undefined, '', 'localhost:3000', 'ftp://localhost'])(
    'stays closed for smtp in development with WEB_PUBLIC_URL %O, never a silent console',
    (webPublicUrl) => {
      const sender = emailSenderFor(
        {
          nodeEnv: 'development',
          provider: 'smtp',
          smtpPort: 1025,
          webPublicUrl,
        },
        clock,
        random,
      );

      expect(sender).toBeInstanceOf(ClosedEmailSender);
      expect(sender.canSend()).toBe(false);
    },
  );
});

describe('ConsoleEmailSender', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes one JSON line to stdout, token included, and never through the Logger', async () => {
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const log = vi.spyOn(Logger.prototype, 'log');

    await new ConsoleEmailSender().send(VERIFICATION);

    expect(write).toHaveBeenCalledExactlyOnceWith(
      `${CONSOLE_EMAIL_PREFIX}${JSON.stringify(VERIFICATION)}\n`,
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('escapes a control character, so one email stays one line', async () => {
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    await new ConsoleEmailSender().send({
      ...VERIFICATION,
      username: 'Fri\neren',
    });

    const [line] = write.mock.calls[0] ?? [];
    expect(String(line).trimEnd()).not.toContain('\n');
  });
});

describe('ClosedEmailSender', () => {
  it('cannot send, and refuses if it is ever asked to', async () => {
    const sender = new ClosedEmailSender();

    expect(sender.canSend()).toBe(false);
    await expect(sender.send()).rejects.toThrow(
      'No email provider is configured',
    );
  });
});
