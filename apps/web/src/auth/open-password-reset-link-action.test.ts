// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openPasswordResetLinkAction } from './open-password-reset-link-action';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  jar: { get: vi.fn(), getAll: vi.fn(), has: vi.fn(), set: vi.fn() },
  credentialCall: vi.fn(),
  redirect: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve(mocks.jar),
  headers: mocks.headers,
}));
// Never called on this path: mocked only so a call would show.
vi.mock('./credential-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./credential-call')>()),
  credentialCall: mocks.credentialCall,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  redirect: mocks.redirect,
}));
vi.mock('@sentry/nextjs', () => ({
  captureException: mocks.captureException,
  captureMessage: mocks.captureMessage,
}));

const TOKEN = 'rT-9_Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs0Zx5Cj2Gh7Uk4Ae';
const ORIGIN = 'https://beta.otakuleague.com';
const OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const STORED = ['__Host-ol_reset', TOKEN, { ...OPTIONS, maxAge: 600 }];

const withOrigin = (origin: string | undefined) =>
  mocks.headers.mockResolvedValue(
    new Headers(origin === undefined ? {} : { origin }),
  );

/** Nothing reached a cookie, the API, a redirect or Sentry. */
const expectNoSideEffect = () => {
  for (const method of Object.values(mocks.jar)) {
    expect(method).not.toHaveBeenCalled();
  }
  expect(mocks.credentialCall).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(mocks.captureException).not.toHaveBeenCalled();
  expect(mocks.captureMessage).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('VERCEL', '1');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('WEB_PUBLIC_URL', ORIGIN);
  withOrigin(ORIGIN);
});

describe('openPasswordResetLinkAction', () => {
  it('stores the mailed token in one reset cookie (10 min) and answers ready, nothing else', async () => {
    const state = await openPasswordResetLinkAction(TOKEN);

    expect(state).toEqual({ kind: 'ready' });
    expect(mocks.jar.set.mock.calls).toEqual([STORED]);
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(mocks.jar.get).not.toHaveBeenCalled();
    expect(mocks.jar.getAll).not.toHaveBeenCalled();
    expect(mocks.jar.has).not.toHaveBeenCalled();
    expect(mocks.credentialCall).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
    expect(mocks.captureMessage).not.toHaveBeenCalled();
  });

  it('on loopback http stores the plain name, without Secure', async () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('WEB_PUBLIC_URL', 'http://localhost:3000');
    withOrigin('http://localhost:3000');

    expect(await openPasswordResetLinkAction(TOKEN)).toEqual({ kind: 'ready' });
    expect(mocks.jar.set.mock.calls).toEqual([
      ['ol_reset', TOKEN, { ...OPTIONS, secure: false, maxAge: 600 }],
    ]);
  });

  // Replay: opening spends nothing (I1), so the same link opened again leaves the same cookie.
  it('stores the same value on every open of one link', async () => {
    for (let open = 0; open < 3; open += 1) {
      expect(await openPasswordResetLinkAction(TOKEN)).toEqual({
        kind: 'ready',
      });
    }
    expect(mocks.jar.set.mock.calls).toEqual([STORED, STORED, STORED]);
  });

  // Brute force: no liveness check, so a guessed token and the real one get the same answer.
  it('answers ready to any well-formed token, with no API call: no oracle for guessing', async () => {
    const guessed = 'A'.repeat(43);
    expect(await openPasswordResetLinkAction(guessed)).toEqual(
      await openPasswordResetLinkAction(TOKEN),
    );
    expect(mocks.credentialCall).not.toHaveBeenCalled();
  });

  it.each(['preview', 'development', ''])(
    'is off with VERCEL_ENV=%o before WEB_PUBLIC_URL or any header is read',
    async (vercelEnv) => {
      vi.stubEnv('VERCEL_ENV', vercelEnv);
      vi.stubEnv('WEB_PUBLIC_URL', undefined);

      expect(await openPasswordResetLinkAction(TOKEN)).toEqual({
        kind: 'off_on_preview',
      });
      expect(mocks.headers).not.toHaveBeenCalled();
      expectNoSideEffect();
    },
  );

  it.each([
    undefined,
    'null',
    'https://evil.example',
    'http://beta.otakuleague.com',
    'https://beta.otakuleague.com.evil.example',
    'https://beta.otakuleague.com:8443',
  ])(
    'refuses Origin %o (CSRF: a foreign site planting its token) with 0 writes, unreported',
    async (origin) => {
      withOrigin(origin);

      expect(await openPasswordResetLinkAction(TOKEN)).toEqual({
        kind: 'unavailable',
      });
      expectNoSideEffect();
    },
  );

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a number', 42],
    ['an object holding the token', { token: TOKEN }],
    ['an array holding the token', [TOKEN]],
    ['an empty string', ''],
    ['42 characters', TOKEN.slice(1)],
    ['44 characters', `${TOKEN}A`],
    ['a padded token', `${TOKEN.slice(1)}=`],
    ['the standard base64 alphabet', `${TOKEN.slice(1)}+`],
    ['a trailing newline', `${TOKEN}\n`],
    ['a leading space', ` ${TOKEN.slice(1)}`],
  ])('answers dead to %s with 0 writes', async (_, token) => {
    expect(await openPasswordResetLinkAction(token)).toEqual({ kind: 'dead' });
    expectNoSideEffect();
  });

  it('lets a missing WEB_PUBLIC_URL throw before the Origin is read, with no write', async () => {
    vi.stubEnv('WEB_PUBLIC_URL', undefined);

    await expect(openPasswordResetLinkAction(TOKEN)).rejects.toBeInstanceOf(
      Error,
    );
    expect(mocks.headers).not.toHaveBeenCalled();
    expectNoSideEffect();
  });

  it('exports only openPasswordResetLinkAction (every export is a public endpoint)', async () => {
    expect(
      Object.keys(await import('./open-password-reset-link-action')),
    ).toEqual(['openPasswordResetLinkAction']);
  });
});
