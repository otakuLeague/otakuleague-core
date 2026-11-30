import { connect } from 'node:net';
import {
  EMAIL_VERIFICATION_LINK,
  PASSWORD_RESET_LINK,
} from '@otakuleague/shared-types';
import type { Clock, Random } from '../common/clock-and-random.module';
import type { AuthEmail, EmailSender } from './email-sender';
import { isEmailAddress } from './sign-up-rules';

/** Never configurable: this sender only reaches Mailpit on this machine (ADR 0020 Addendum OTA-186). */
const LOOPBACK_SMTP_HOST = '127.0.0.1';
/** For the whole dialogue, from connect to QUIT. */
const SMTP_TIMEOUT_MS = 5_000;
const SENDER_ADDRESS = 'no-reply@otakuleague.test';
const DEV_MAIL_FROM = `OtakuLeague dev <${SENDER_ADDRESS}>`;
// One reply, continuation lines included; Mailpit's EHLO answer is under 200 characters.
const MAX_REPLY_LENGTH = 8_192;
// RFC 5321 path limit; sign-up's DTO caps the raw address at the same length.
const MAX_ADDRESS_LENGTH = 254;
// Printable ASCII, at most 998 characters (RFC 5322): no CR or LF can end DATA early.
const PLAIN_LINE = /^[ -~]{0,998}$/;
const REPLY_LINE = /^\d{3}(?:[ -]|$)/;

export type SmtpStep =
  'greeting' | 'ehlo' | 'mail_from' | 'rcpt_to' | 'data' | 'message' | 'quit';

const EXPECTED_REPLIES: Readonly<Record<SmtpStep, readonly number[]>> = {
  greeting: [220],
  ehlo: [250],
  mail_from: [250],
  rcpt_to: [250, 251],
  data: [354],
  message: [250],
  quit: [221],
};

type SmtpExchange =
  | { readonly step: 'greeting' }
  | { readonly step: Exclude<SmtpStep, 'greeting'>; readonly command: string };

/** Why a send failed: a step and a reply code at most, never the address, the token or the server's text. */
export type SmtpFailure =
  | { readonly kind: 'unsafe_recipient' | 'unsafe_message' }
  | {
      readonly kind: 'unexpected_reply';
      readonly step: SmtpStep;
      readonly code: number;
    }
  | {
      readonly kind:
        | 'connection_failed'
        | 'connection_closed'
        | 'malformed_reply'
        | 'timed_out';
      readonly step: SmtpStep;
    };

function describeFailure(failure: SmtpFailure): string {
  switch (failure.kind) {
    case 'unsafe_recipient':
    case 'unsafe_message':
      return `SMTP send refused before connecting (${failure.kind})`;
    case 'unexpected_reply':
      return `SMTP ${failure.step} failed with reply ${String(failure.code)}`;
    default:
      return `SMTP ${failure.step} failed (${failure.kind})`;
  }
}

export class SmtpSendError extends Error {
  constructor(readonly failure: SmtpFailure) {
    super(describeFailure(failure));
    this.name = 'SmtpSendError';
  }
}

/** The links a mail can carry, each defined once in shared types. */
type MailedLink = typeof EMAIL_VERIFICATION_LINK | typeof PASSWORD_RESET_LINK;

/**
 * `<origin><path>?token=<token>` for a `query` link, `<origin><path>#token=<token>` for a
 * `fragment` one, which a browser never sends to a server (ADR 0021 Decision 6). The origin only,
 * so credentials or a path in the URL never reach a mail; the token is encoded either way, so it
 * can never add a parameter or a fragment.
 */
export function tokenLink(
  target: MailedLink,
  webPublicUrl: string,
  token: string,
): string {
  const link = new URL(target.path, new URL(webPublicUrl).origin);
  switch (target.tokenIn) {
    case 'query':
      link.searchParams.set(target.tokenParam, token);
      return link.href;
    case 'fragment':
      // The hash setter leaves "&", "=" and "#" as they are, hence the encoding.
      link.hash = `${target.tokenParam}=${encodeURIComponent(token)}`;
      return link.href;
  }
}

function contentOf(
  email: AuthEmail,
  webPublicUrl: string,
): { readonly subject: string; readonly body: readonly string[] } {
  switch (email.kind) {
    case 'email_verification':
      return {
        subject: 'Confirm your OtakuLeague email',
        body: [
          `${email.username},`,
          '',
          'Confirm your email address to finish signing up:',
          tokenLink(EMAIL_VERIFICATION_LINK, webPublicUrl, email.token),
          '',
          'If you did not sign up, ignore this email.',
        ],
      };
    case 'sign_up_notice':
      return {
        subject: 'Someone tried to sign up with your email',
        body: [
          'Someone tried to create an OtakuLeague account with this email address.',
          'Your account has not changed. If it was you, sign in instead; otherwise ignore this email.',
        ],
      };
    case 'password_reset':
      return {
        subject: 'Reset your OtakuLeague password',
        body: [
          'Choose a new password with this link. It works once and expires in one hour:',
          tokenLink(PASSWORD_RESET_LINK, webPublicUrl, email.token),
          '',
          'If you did not ask for this, ignore this email: your password has not changed.',
        ],
      };
    case 'password_changed':
      return {
        subject: 'Your OtakuLeague password was changed',
        body: [
          'The password of your OtakuLeague account was just changed with a reset link sent to this address. Every device was signed out.',
          '',
          'If this was you, sign in with your new password: there is nothing else to do.',
          'If it was not you, someone else can read this mailbox: change your email password first, then ask for a new reset link from the sign-in page.',
        ],
      };
  }
}

/** Headers and body, one entry per line; Date and Message-ID come from the injected Clock and Random. */
function messageLines(
  email: AuthEmail,
  context: {
    readonly webPublicUrl: string;
    readonly date: Date;
    readonly messageId: string;
  },
): readonly string[] {
  const { subject, body } = contentOf(email, context.webPublicUrl);
  return [
    `From: ${DEV_MAIL_FROM}`,
    `To: <${email.to}>`,
    `Subject: ${subject}`,
    `Date: ${context.date.toUTCString().replace(/GMT$/, '+0000')}`,
    `Message-ID: <${context.messageId}@otakuleague.test>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=us-ascii',
    'Content-Transfer-Encoding: 7bit',
    '',
    ...body,
  ];
}

/** CRLF line ends, a leading dot doubled (RFC 5321 4.5.2), then the lone-dot terminator. */
export function smtpDataOf(lines: readonly string[]): string {
  return [
    ...lines.map((line) => (line.startsWith('.') ? `.${line}` : line)),
    '.',
  ].join('\r\n');
}

type ReplyParse =
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'reply'; readonly code: number }
  | { readonly kind: 'malformed' };

/**
 * The one reply `buffer` holds. The client never pipelines, so anything after the reply's last
 * line (a second reply, or the start of one) is unsolicited and malformed, like a continuation line
 * whose code differs from the others.
 */
export function parseReply(buffer: string): ReplyParse {
  if (buffer.length > MAX_REPLY_LENGTH) return { kind: 'malformed' };
  const lines = buffer.split('\r\n');
  const rest = lines.pop() ?? '';
  const code = lines[0]?.slice(0, 3);
  const wellFormed = lines.every(
    (line) => REPLY_LINE.test(line) && line.startsWith(code ?? ''),
  );
  if (!wellFormed) return { kind: 'malformed' };
  const lastLine = lines.findIndex((line) => line[3] !== '-');
  if (lastLine === -1) return { kind: 'incomplete' };
  return lastLine === lines.length - 1 && rest === ''
    ? { kind: 'reply', code: Number(code) }
    : { kind: 'malformed' };
}

function dialogueFor(to: string, data: string): readonly SmtpExchange[] {
  return [
    { step: 'greeting' },
    { step: 'ehlo', command: 'EHLO localhost' },
    { step: 'mail_from', command: `MAIL FROM:<${SENDER_ADDRESS}>` },
    { step: 'rcpt_to', command: `RCPT TO:<${to}>` },
    { step: 'data', command: 'DATA' },
    { step: 'message', command: data },
    { step: 'quit', command: 'QUIT' },
  ];
}

/** One reply per exchange, in order; the socket is destroyed and the timer cleared on every path. */
function runDialogue(
  port: number,
  timeoutMs: number,
  dialogue: readonly SmtpExchange[],
): Promise<void> {
  return new Promise((resolve, reject) => {
    let index = 0;
    let buffer = '';
    let settled = false;
    // Set by the 250 after the message: from then on QUIT is best effort.
    let delivered = false;
    const socket = connect({ host: LOOPBACK_SMTP_HOST, port });
    const step = (): SmtpStep => dialogue[index]?.step ?? 'quit';
    const finish = (failure: SmtpFailure | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (failure === null || delivered) resolve();
      else reject(new SmtpSendError(failure));
    };
    // Only events call finish, so the timer is always set by then.
    const timer = setTimeout(() => {
      finish({ kind: 'timed_out', step: step() });
    }, timeoutMs);
    socket.on('error', () => {
      finish({ kind: 'connection_failed', step: step() });
    });
    socket.on('close', () => {
      finish({ kind: 'connection_closed', step: step() });
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString('latin1');
      const parsed = parseReply(buffer);
      if (parsed.kind === 'incomplete') return;
      buffer = '';
      if (parsed.kind === 'malformed') {
        finish({ kind: 'malformed_reply', step: step() });
        return;
      }
      if (!EXPECTED_REPLIES[step()].includes(parsed.code)) {
        finish({ kind: 'unexpected_reply', step: step(), code: parsed.code });
        return;
      }
      delivered ||= step() === 'message';
      index += 1;
      const next = dialogue[index];
      if (next === undefined) finish(null);
      else if (next.step !== 'greeting') socket.write(`${next.command}\r\n`);
    });
  });
}

/**
 * Development only (emailSenderFor: NODE_ENV=development and EMAIL_PROVIDER=smtp): one SMTP
 * dialogue per mail with Mailpit on 127.0.0.1, ASCII text/plain, no TLS, no auth, no retry, no log.
 * `implements`, not `extends`: email-sender.ts builds this class, so a value import back would be a cycle.
 */
export class LoopbackSmtpEmailSender implements EmailSender {
  constructor(
    private readonly settings: {
      readonly port: number;
      readonly webPublicUrl: string;
      readonly timeoutMs?: number;
    },
    private readonly clock: Clock,
    private readonly random: Random,
  ) {}

  canSend(): boolean {
    return true;
  }

  async send(email: AuthEmail): Promise<void> {
    if (email.to.length > MAX_ADDRESS_LENGTH || !isEmailAddress(email.to))
      throw new SmtpSendError({ kind: 'unsafe_recipient' });
    const lines = messageLines(email, {
      webPublicUrl: this.settings.webPublicUrl,
      date: this.clock.now(),
      messageId: this.random.uuid(),
    });
    if (!lines.every((line) => PLAIN_LINE.test(line))) {
      throw new SmtpSendError({ kind: 'unsafe_message' });
    }
    await runDialogue(
      this.settings.port,
      this.settings.timeoutMs ?? SMTP_TIMEOUT_MS,
      dialogueFor(email.to, smtpDataOf(lines)),
    );
  }
}
