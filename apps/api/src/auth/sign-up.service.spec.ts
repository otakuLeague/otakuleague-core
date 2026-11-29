import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { SmtpSendError } from './loopback-smtp-email-sender';
import { isUsernameKeyConflict, sendFailureWarning } from './sign-up.service';

function knownError(
  code: string,
  meta: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('fake database error', {
    code,
    clientVersion: 'test',
    meta,
  });
}

/** A raw-query failure as the pg adapter wraps it. */
const rawError = (cause: Record<string, unknown>) =>
  knownError('P2010', {
    driverAdapterError: { name: 'DriverAdapterError', cause },
  });

describe('isUsernameKeyConflict', () => {
  it.each([
    [
      'a raw unique violation naming the column',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { fields: ['username_key'] },
      }),
    ],
    [
      'a raw unique violation naming the index',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { index: 'app_user_username_key_key' },
      }),
    ],
    [
      'a raw 23505 known only by its message',
      rawError({
        kind: 'postgres',
        originalCode: '23505',
        originalMessage:
          'duplicate key value violates unique constraint "app_user_username_key_key"',
      }),
    ],
    [
      'a P2002 with its target',
      knownError('P2002', { target: ['username_key'] }),
    ],
  ])('maps %s to the 409', (_, error) => {
    expect(isUsernameKeyConflict(error)).toBe(true);
  });

  it.each([
    [
      'a unique violation on the email',
      rawError({
        kind: 'UniqueConstraintViolation',
        constraint: { fields: ['email'] },
      }),
    ],
    [
      'another raw failure that quotes the column',
      rawError({
        kind: 'postgres',
        originalCode: '57014',
        originalMessage: 'canceling statement: username_key',
      }),
    ],
    [
      'another known error naming the column',
      knownError('P2025', { target: ['username_key'] }),
    ],
    ['a plain error', new Error('username_key')],
    ['a non-error', 'username_key'],
  ])('leaves %s alone (it propagates)', (_, error) => {
    expect(isUsernameKeyConflict(error)).toBe(false);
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
