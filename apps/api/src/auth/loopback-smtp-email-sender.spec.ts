import { createServer, type Server, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  EMAIL_VERIFICATION_LINK,
  PASSWORD_RESET_LINK,
  redactText,
} from '@otakuleague/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, SequentialRandom } from '../testing/test-app';
import { normaliseIdentifier } from './credential-rules';
import type { AuthEmail } from './email-sender';
import {
  LoopbackSmtpEmailSender,
  parseReply,
  smtpDataOf,
  SmtpSendError,
  tokenLink,
} from './loopback-smtp-email-sender';

const TOKEN = 'fake-verification-token-'.padEnd(43, 'A');
const ADDRESS = 'frieren@example.test';
const VERIFICATION: AuthEmail = {
  kind: 'email_verification',
  to: normaliseIdentifier(ADDRESS),
  username: 'Frieren',
  token: TOKEN,
};
const RESET: AuthEmail = {
  kind: 'password_reset',
  to: normaliseIdentifier(ADDRESS),
  token: TOKEN,
};
const NOTICE: AuthEmail = {
  kind: 'sign_up_notice',
  to: normaliseIdentifier(ADDRESS),
};
const CHANGED: AuthEmail = {
  kind: 'password_changed',
  to: normaliseIdentifier(ADDRESS),
};

/** What the fake server writes back to one command line, in chunks; empty means silence. */
type ReplyScript = (command: string) => readonly string[];

const MAILPIT_LIKE: ReplyScript = (command) => {
  if (command.startsWith('EHLO'))
    return ['250-mailpit\r\n250-SIZE 0\r\n250 AUTH PLAIN\r\n'];
  if (command === 'DATA') return ['354 go ahead\r\n'];
  if (command === '.') return ['250 2.0.0 Ok: queued as fake\r\n'];
  if (command === 'QUIT') return ['221 2.0.0 Bye\r\n'];
  return ['250 2.1.0 Ok\r\n'];
};

interface FakeSmtp {
  readonly port: number;
  readonly connections: () => number;
  readonly openSockets: () => number;
  /** Command lines outside DATA, without CRLF. */
  readonly commands: string[];
  /** DATA lines as they came over the wire (dot-stuffed), without the terminator. */
  readonly dataLines: string[];
}

const servers: Server[] = [];

async function writeChunks(
  socket: Socket,
  chunks: readonly string[],
): Promise<void> {
  for (const [index, chunk] of chunks.entries()) {
    // A pause between chunks, so the client gets them as separate reads.
    if (index > 0) await delay(10);
    if (!socket.destroyed) socket.write(chunk);
  }
}

async function startFakeSmtp(
  options: {
    readonly greeting?: readonly string[];
    readonly replyTo?: ReplyScript;
    /** Destroys the connection after this command, without replying. */
    readonly dropAfter?: string;
  } = {},
): Promise<FakeSmtp> {
  const replyTo = options.replyTo ?? MAILPIT_LIKE;
  let connections = 0;
  const sockets = new Set<Socket>();
  const commands: string[] = [];
  const dataLines: string[] = [];
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = '';
    let inData = false;
    let replies = writeChunks(
      socket,
      options.greeting ?? ['220 fake ESMTP\r\n'],
    );
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (inData && line !== '.') {
          dataLines.push(line);
          continue;
        }
        if (!inData) commands.push(line);
        inData = line === 'DATA';
        if (line === options.dropAfter) {
          socket.destroy();
          return;
        }
        replies = replies.then(() => writeChunks(socket, replyTo(line)));
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('no port');
  return {
    port: address.port,
    connections: () => connections,
    openSockets: () => sockets.size,
    commands,
    dataLines,
  };
}

function senderFor(port: number, timeoutMs?: number): LoopbackSmtpEmailSender {
  return new LoopbackSmtpEmailSender(
    { port, webPublicUrl: 'http://localhost:3000', timeoutMs },
    new FixedClock(new Date('2026-11-29T12:00:00Z')),
    new SequentialRandom(),
  );
}

async function failureOf(sending: Promise<void>): Promise<SmtpSendError> {
  const error: unknown = await sending.then(
    () => new Error('expected the send to fail'),
    (reason: unknown) => reason,
  );
  if (!(error instanceof SmtpSendError)) throw error;
  return error;
}

/** Never the address, the token or anything the server said; the log redaction leaves it as is. */
function expectSafeMessage(error: SmtpSendError, serverText = ''): void {
  for (const text of [error.message, String(error.stack)]) {
    expect(text).not.toContain(ADDRESS);
    expect(text).not.toContain(TOKEN);
    if (serverText !== '') expect(text).not.toContain(serverText);
  }
  expect(redactText(error.message)).toBe(error.message);
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

describe('LoopbackSmtpEmailSender', () => {
  it('runs the whole dialogue and delivers the verify link, clickable and exact', async () => {
    const smtp = await startFakeSmtp();

    await senderFor(smtp.port).send(VERIFICATION);

    expect(smtp.commands).toEqual([
      'EHLO localhost',
      'MAIL FROM:<no-reply@otakuleague.test>',
      `RCPT TO:<${ADDRESS}>`,
      'DATA',
      'QUIT',
    ]);
    expect(smtp.dataLines).toEqual([
      'From: OtakuLeague dev <no-reply@otakuleague.test>',
      `To: <${ADDRESS}>`,
      'Subject: Confirm your OtakuLeague email',
      'Date: Sun, 29 Nov 2026 12:00:00 +0000',
      'Message-ID: <00000000-0000-4000-8000-000000000001@otakuleague.test>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=us-ascii',
      'Content-Transfer-Encoding: 7bit',
      '',
      'Frieren,',
      '',
      'Confirm your email address to finish signing up:',
      `http://localhost:3000/auth/verify?token=${TOKEN}`,
      '',
      'If you did not sign up, ignore this email.',
    ]);
    expect(smtp.connections()).toBe(1);
    await vi.waitFor(() => {
      expect(smtp.openSockets()).toBe(0);
    });
  });

  it('sends a token-less kind without any token or verify link', async () => {
    const smtp = await startFakeSmtp();

    await senderFor(smtp.port).send(NOTICE);

    const message = smtp.dataLines.join('\n');
    expect(message).toContain(
      'Subject: Someone tried to sign up with your email',
    );
    expect(message).not.toContain('/auth/verify');
    expect(message).not.toContain('token');
  });

  it('delivers the reset link, exact, and never the verify link', async () => {
    const smtp = await startFakeSmtp();

    await senderFor(smtp.port).send(RESET);

    expect(smtp.dataLines.slice(2, 3)).toEqual([
      'Subject: Reset your OtakuLeague password',
    ]);
    expect(smtp.dataLines.slice(9)).toEqual([
      'Choose a new password with this link. It works once and expires in one hour:',
      `http://localhost:3000/auth/reset#token=${TOKEN}`,
      '',
      'If you did not ask for this, ignore this email: your password has not changed.',
    ]);
    expect(smtp.dataLines.join('\n')).not.toContain('/auth/verify');
  });

  it('tells the owner the password was changed, exact, with no link, token or path', async () => {
    const smtp = await startFakeSmtp();

    await senderFor(smtp.port).send(CHANGED);

    expect(smtp.dataLines.slice(2, 3)).toEqual([
      'Subject: Your OtakuLeague password was changed',
    ]);
    expect(smtp.dataLines.slice(9)).toEqual([
      'The password of your OtakuLeague account was just changed with a reset link sent to this address. Every device was signed out.',
      '',
      'If this was you, sign in with your new password: there is nothing else to do.',
      'If it was not you, someone else can read this mailbox: change your email password first, then ask for a new reset link from the sign-in page.',
    ]);
    const message = smtp.dataLines.join('\n');
    for (const forbidden of ['http', 'token', '/auth/']) {
      expect(message).not.toContain(forbidden);
    }
  });

  it('reads multi-line replies, and replies split across reads', async () => {
    const smtp = await startFakeSmtp({
      greeting: ['22', '0-fake\r\n220', ' ready\r\n'],
      replyTo: (command) =>
        command.startsWith('EHLO')
          ? ['250-fake\r\n', '250-PIPELINING\r\n250 SMTP', 'UTF8\r\n']
          : MAILPIT_LIKE(command),
    });

    await senderFor(smtp.port).send(VERIFICATION);

    expect(smtp.commands.at(-1)).toBe('QUIT');
  });

  it('doubles a leading dot, so a line of the mail never ends DATA early', async () => {
    const smtp = await startFakeSmtp();

    await senderFor(smtp.port).send({ ...VERIFICATION, username: '.hack' });

    expect(smtp.dataLines).toContain('..hack,');
    expect(smtp.dataLines).not.toContain('.hack,');
    expect(smtp.commands).toEqual(expect.arrayContaining(['DATA', 'QUIT']));
  });

  it('rejects a 550 with the step and the code only, never the address, token or server text', async () => {
    const serverText = `no such user ${ADDRESS} ${TOKEN}`;
    const smtp = await startFakeSmtp({
      replyTo: (command) =>
        command.startsWith('RCPT')
          ? [`550 5.1.1 ${serverText}\r\n`]
          : MAILPIT_LIKE(command),
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'unexpected_reply',
      step: 'rcpt_to',
      code: 550,
    });
    expect(error.message).toBe('SMTP rcpt_to failed with reply 550');
    expectSafeMessage(error, serverText);
    expect(smtp.commands).not.toContain('DATA');
    await vi.waitFor(() => {
      expect(smtp.openSockets()).toBe(0);
    });
  });

  it('gives up on a silent server after the timeout and closes the connection', async () => {
    const smtp = await startFakeSmtp({ greeting: [] });

    const error = await failureOf(senderFor(smtp.port, 50).send(VERIFICATION));

    expect(error.failure).toEqual({ kind: 'timed_out', step: 'greeting' });
    expectSafeMessage(error);
    await vi.waitFor(() => {
      expect(smtp.openSockets()).toBe(0);
    });
  });

  it('times out at the step that got no answer', async () => {
    const smtp = await startFakeSmtp({
      replyTo: (command) => (command === 'DATA' ? [] : MAILPIT_LIKE(command)),
    });

    const error = await failureOf(
      senderFor(smtp.port, 1_000).send(VERIFICATION),
    );

    expect(error.failure).toEqual({ kind: 'timed_out', step: 'data' });
  });

  it('rejects when nothing listens on the port', async () => {
    const smtp = await startFakeSmtp();
    await new Promise<void>((resolve) => {
      servers.pop()?.close(() => {
        resolve();
      });
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'connection_failed',
      step: 'greeting',
    });
    expectSafeMessage(error);
  });

  it('rejects when the server hangs up mid-dialogue', async () => {
    const smtp = await startFakeSmtp({
      dropAfter: 'MAIL FROM:<no-reply@otakuleague.test>',
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'connection_closed',
      step: 'mail_from',
    });
  });

  it('succeeds on the 250 after the message: QUIT is best effort', async () => {
    const smtp = await startFakeSmtp({ dropAfter: 'QUIT' });

    await senderFor(smtp.port).send(VERIFICATION);

    expect(smtp.commands.at(-1)).toBe('QUIT');
  });

  it('rejects a 552 at the message step, with the step and the code only', async () => {
    const smtp = await startFakeSmtp({
      replyTo: (command) =>
        command === '.'
          ? [`552 5.3.4 too big for ${ADDRESS}\r\n`]
          : MAILPIT_LIKE(command),
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'unexpected_reply',
      step: 'message',
      code: 552,
    });
    expectSafeMessage(error, 'too big');
  });

  it('calls replies it never asked for malformed, and sends no DATA', async () => {
    const smtp = await startFakeSmtp({
      greeting: [
        '220 fake\r\n250 ok\r\n250 ok\r\n250 ok\r\n354 go\r\n250 ok\r\n221 bye\r\n',
      ],
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'malformed_reply',
      step: 'greeting',
    });
    expect(smtp.commands).not.toContain('DATA');
  });

  it('rejects a reply that is not SMTP', async () => {
    const smtp = await startFakeSmtp({
      greeting: ['HTTP/1.1 400 Bad Request\r\n'],
    });

    const error = await failureOf(senderFor(smtp.port).send(VERIFICATION));

    expect(error.failure).toEqual({
      kind: 'malformed_reply',
      step: 'greeting',
    });
  });

  it.each([
    ['a CR LF', 'fri\r\neren@example.test'],
    ['a bare LF', 'frieren@example.test\nRCPT TO:<eve@example.test'],
    ['angle brackets', 'frieren@example.test>,<eve@example.test'],
    ['a non-ASCII letter', 'frieren@exämple.test'],
    ['no @', 'frieren.example.test'],
    ['a 65-character local part', `${'a'.repeat(65)}@example.test`],
    [
      '255 characters',
      `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.test`,
    ],
  ])(
    'refuses an address with %s before connecting (zero connections)',
    async (_, to) => {
      const smtp = await startFakeSmtp();

      const error = await failureOf(
        senderFor(smtp.port).send({
          ...VERIFICATION,
          to: normaliseIdentifier(to),
        }),
      );

      expect(error.failure).toEqual({ kind: 'unsafe_recipient' });
      expect(error.message).not.toContain('eve@');
      expect(smtp.connections()).toBe(0);
    },
  );

  it('accepts an address of 254 characters with a 64-character local part', async () => {
    const smtp = await startFakeSmtp();
    const to = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(56)}.test`;
    expect(to).toHaveLength(254);

    await senderFor(smtp.port).send({
      ...VERIFICATION,
      to: normaliseIdentifier(to),
    });

    expect(smtp.commands).toContain(`RCPT TO:<${to}>`);
  });

  it.each([
    [
      'a CR LF dot line (SMTP smuggling)',
      'Frieren\r\n.\r\nMAIL FROM:<eve@example.test>',
    ],
    ['a non-ASCII letter', 'Frïeren'],
  ])(
    'refuses a mail with %s before connecting (zero connections)',
    async (_, username) => {
      const smtp = await startFakeSmtp();

      const error = await failureOf(
        senderFor(smtp.port).send({ ...VERIFICATION, username }),
      );

      expect(error.failure).toEqual({ kind: 'unsafe_message' });
      expectSafeMessage(error);
      expect(smtp.connections()).toBe(0);
    },
  );
});

describe('parseReply', () => {
  it('reads a multi-line reply as one code, at its last line', () => {
    expect(parseReply('250-a\r\n250-b\r\n250 c\r\n')).toEqual({
      kind: 'reply',
      code: 250,
    });
    expect(parseReply('221\r\n')).toEqual({ kind: 'reply', code: 221 });
  });

  it.each([['250-a\r\n25'], ['250-a\r\n'], ['22']])(
    'waits for more after %j',
    (buffer) => {
      expect(parseReply(buffer)).toEqual({ kind: 'incomplete' });
    },
  );

  it.each([
    ['text', 'hello\r\n'],
    ['a short code', '25 ok\r\n'],
    ['two replies (never asked for)', '250 a\r\n354 go\r\n'],
    ['a reply followed by more', '250 a\r\n3'],
    ['a continuation with another code', '250-a\r\n550 no\r\n'],
    ['an over-long reply', `250 ${'a'.repeat(8_192)}\r\n`],
    ['an over-long unfinished line', `250 ${'a'.repeat(8_192)}`],
  ])('calls %s malformed', (_, buffer) => {
    expect(parseReply(buffer)).toEqual({ kind: 'malformed' });
  });
});

describe('smtpDataOf', () => {
  it('joins with CRLF, doubles each leading dot and ends with the lone dot', () => {
    expect(smtpDataOf(['a', '.b', '..c', ''])).toBe(
      'a\r\n..b\r\n...c\r\n\r\n.',
    );
  });
});

describe('tokenLink', () => {
  it.each([
    'http://localhost:3000',
    'http://localhost:3000/',
    'http://user:secret@localhost:3000/some/path?x=1#y',
  ])('keeps the origin of %s only', (webPublicUrl) => {
    expect(tokenLink(EMAIL_VERIFICATION_LINK, webPublicUrl, TOKEN)).toBe(
      `http://localhost:3000/auth/verify?token=${TOKEN}`,
    );
    expect(tokenLink(PASSWORD_RESET_LINK, webPublicUrl, TOKEN)).toBe(
      `http://localhost:3000/auth/reset#token=${TOKEN}`,
    );
  });

  it('encodes a token, so it can never add a parameter or a fragment', () => {
    expect(
      tokenLink(EMAIL_VERIFICATION_LINK, 'http://localhost:3000', 'a&b=c#d'),
    ).toBe('http://localhost:3000/auth/verify?token=a%26b%3Dc%23d');
    expect(
      tokenLink(PASSWORD_RESET_LINK, 'http://localhost:3000', 'a&b=c#d'),
    ).toBe('http://localhost:3000/auth/reset#token=a%26b%3Dc%23d');
  });

  it.each([TOKEN, 'a&b=c#d', 'a+b c%2F?'])(
    'puts the reset token %s in the fragment only, read back whole (ADR 0021 Decision 6)',
    (token) => {
      const link = new URL(
        tokenLink(PASSWORD_RESET_LINK, 'http://localhost:3000', token),
      );

      expect(link.search).toBe('');
      expect(link.pathname).toBe(PASSWORD_RESET_LINK.path);
      expect(
        new URLSearchParams(link.hash.slice(1)).getAll(
          PASSWORD_RESET_LINK.tokenParam,
        ),
      ).toEqual([token]);
    },
  );
});
