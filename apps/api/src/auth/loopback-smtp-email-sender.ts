import { connect } from 'node:net';
import { EMAIL_VERIFICATION_LINK } from '@otakuleague/shared-types';
import type { Clock, Random } from '../common/clock-and-random.module';
import type { AuthEmail, EmailSender } from './email-sender';

/** Never configurable: this sender only reaches Mailpit on this machine (ADR 0020 Addendum OTA-186). */
export const LOOPBACK_SMTP_HOST = '127.0.0.1';
/** For the whole dialogue, from connect to QUIT. */
export const SMTP_TIMEOUT_MS = 5_000;
export const DEV_MAIL_FROM = 'OtakuLeague dev <no-reply@otakuleague.test>';
const SENDER_ADDRESS = 'no-reply@otakuleague.test';
const MAX_REPLY_LINE = 2_048;
// One @, printable ASCII on both sides without space, <, > or @: nothing can end the SMTP command.
const PLAIN_ADDRESS = /^[!-;=?A-~]{1,64}@[!-;=?A-~]{1,189}$/;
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

/** `<origin><path>?token=<token>`: the origin only, so credentials or a path in the URL never reach a mail. */
export function verificationLink(webPublicUrl: string, token: string): string {
  const link = new URL(
    EMAIL_VERIFICATION_LINK.path,
    new URL(webPublicUrl).origin,
  );
  link.searchParams.set(EMAIL_VERIFICATION_LINK.tokenParam, token);
  return link.href;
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
          verificationLink(webPublicUrl, email.token),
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
  }
}

/** Headers and body, one entry per line; Date and Message-ID come from the injected Clock and Random. */
export function messageLines(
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
  | {
      readonly kind: 'parsed';
      readonly codes: readonly number[];
      readonly rest: string;
    }
  | { readonly kind: 'malformed' };

/** The code of each complete reply in `buffer` (a multi-line one counts once, at its last line). */
export function parseReplies(buffer: string): ReplyParse {
  const lines = buffer.split('\r\n');
  const rest = lines.pop() ?? '';
  const wellFormed = lines.every(
    (line) => line.length <= MAX_REPLY_LINE && REPLY_LINE.test(line),
  );
  if (!wellFormed || rest.length > MAX_REPLY_LINE) return { kind: 'malformed' };
  const codes = lines
    .filter((line) => line[3] !== '-')
    .map((line) => Number(line.slice(0, 3)));
  return { kind: 'parsed', codes, rest };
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
    const socket = connect({ host: LOOPBACK_SMTP_HOST, port });
    const step = (): SmtpStep => dialogue[index]?.step ?? 'quit';
    const finish = (failure: SmtpFailure | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (failure === null) resolve();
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
      const parsed = parseReplies(buffer + chunk.toString('latin1'));
      if (parsed.kind === 'malformed') {
        finish({ kind: 'malformed_reply', step: step() });
        return;
      }
      buffer = parsed.rest;
      for (const code of parsed.codes) {
        if (!EXPECTED_REPLIES[step()].includes(code)) {
          finish({ kind: 'unexpected_reply', step: step(), code });
          return;
        }
        index += 1;
        const next = dialogue[index];
        if (next === undefined) {
          finish(null);
          return;
        }
        if (next.step !== 'greeting') socket.write(`${next.command}\r\n`);
      }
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
    if (!PLAIN_ADDRESS.test(email.to))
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
