// @vitest-environment node
import type { ApiErrorCode } from '@otakuleague/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiFailure } from '../api/client';
import type {
  CredentialCallResult,
  CredentialRequest,
} from './credential-call';
import { openPasswordResetLinkAction } from './open-password-reset-link-action';

// Not mocked: `next/navigation`. A redirect would throw, and every test here expects an answer.
const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  jar: { get: vi.fn(), getAll: vi.fn(), has: vi.fn(), set: vi.fn() },
  credentialCall: vi.fn(),
  reportClientIpUnknown: vi.fn(),
  reportAuthCallFault: vi.fn(),
}));
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve(mocks.jar),
  headers: mocks.headers,
}));
vi.mock('./credential-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./credential-call')>()),
  credentialCall: mocks.credentialCall,
}));
vi.mock('./auth-reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth-reports')>()),
  reportClientIpUnknown: mocks.reportClientIpUnknown,
  reportAuthCallFault: mocks.reportAuthCallFault,
}));

const TOKEN = 'rT-9_Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs0Zx5Cj2Gh7Uk4Ae';
const ORIGIN = 'https://beta.otakuleague.com';
const OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const STORED = ['__Host-ol_reset', TOKEN, { ...OPTIONS, maxAge: 600 }];

type CheckCall = CredentialCallResult<undefined>;
const LIVE: CheckCall = {
  kind: 'called',
  result: { ok: true, data: undefined },
};
const failedWith = (failure: ApiFailure): CheckCall => ({
  kind: 'called',
  result: { ok: false, failure },
});
/** The token rides in every message, so an action that passed the envelope on would show it. */
const apiError = (status: number, code: ApiErrorCode, retryAfter?: number) =>
  failedWith({
    kind: 'api_error',
    status,
    error: {
      error:
        code === 'VALIDATION_FAILED'
          ? { code, message: TOKEN, details: [] }
          : { code, message: TOKEN },
    },
    ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
  });
const CLIENT_IP_UNKNOWN: CheckCall = {
  kind: 'refused',
  reason: 'client_ip_unknown',
};
// ADR 0021 Addendum 1k: the first 8 hex of SHA-256 over the label then TOKEN, recomputed with Node.
const READY = { kind: 'ready', fingerprint: 'b1b93932' };
const UNAVAILABLE = { kind: 'unavailable' };
const RATE_LIMITED = { kind: 'rate_limited', retryAfterSeconds: 540 };

const withOrigin = (origin: string | undefined) =>
  mocks.headers.mockResolvedValue(
    new Headers(origin === undefined ? {} : { origin }),
  );

/** Nothing reached a cookie, the API or Sentry. */
const expectNoSideEffect = () => {
  for (const method of Object.values(mocks.jar)) {
    expect(method).not.toHaveBeenCalled();
  }
  expect(mocks.credentialCall).not.toHaveBeenCalled();
  expect(mocks.reportClientIpUnknown).not.toHaveBeenCalled();
  expect(mocks.reportAuthCallFault).not.toHaveBeenCalled();
};

/** The cookie jar saw exactly these writes and was never read. */
const expectWrites = (writes: unknown[]) => {
  expect(mocks.jar.set.mock.calls).toEqual(writes);
  expect(mocks.jar.get).not.toHaveBeenCalled();
  expect(mocks.jar.getAll).not.toHaveBeenCalled();
  expect(mocks.jar.has).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('VERCEL', '1');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('WEB_PUBLIC_URL', ORIGIN);
  withOrigin(ORIGIN);
  mocks.credentialCall.mockResolvedValue(LIVE);
});

describe('openPasswordResetLinkAction', () => {
  it('checks the token once, then stores it in one reset cookie (10 min) and answers ready', async () => {
    const state = await openPasswordResetLinkAction(TOKEN);

    expect(state).toEqual(READY);
    expect(mocks.credentialCall.mock.calls).toEqual([
      [
        {
          path: '/auth/password-reset/check',
          body: { token: TOKEN },
          isExpectedBody: expect.any(Function) as unknown,
        },
      ],
    ]);
    expectWrites([STORED]);
    expect(mocks.reportClientIpUnknown).not.toHaveBeenCalled();
    expect(mocks.reportAuthCallFault).not.toHaveBeenCalled();
    expect(JSON.stringify(state)).not.toContain(TOKEN);
  });

  // L1: the fingerprint names the token this open checked and stored, never another one.
  it('answers another fingerprint for another token, each stored under its own value', async () => {
    const other = `${TOKEN.slice(0, -1)}f`;

    expect(await openPasswordResetLinkAction(other)).toStrictEqual({
      kind: 'ready',
      fingerprint: '56d99925',
    });
    expect(await openPasswordResetLinkAction(TOKEN)).toStrictEqual(READY);
    expectWrites([['__Host-ol_reset', other, STORED[2]], STORED]);
  });

  it('on loopback http stores the plain name, without Secure', async () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('WEB_PUBLIC_URL', 'http://localhost:3000');
    withOrigin('http://localhost:3000');

    expect(await openPasswordResetLinkAction(TOKEN)).toEqual(READY);
    expectWrites([
      ['ol_reset', TOKEN, { ...OPTIONS, secure: false, maxAge: 600 }],
    ]);
  });

  // M2: the client hands an empty 204 or 205 over as `undefined`, so only that body is live.
  it.each([
    [undefined, READY, [STORED], []],
    [{}, UNAVAILABLE, [], [['reset-check', 'invalid_response']]],
    [null, UNAVAILABLE, [], [['reset-check', 'invalid_response']]],
    ['', UNAVAILABLE, [], [['reset-check', 'invalid_response']]],
  ])(
    'takes a 2xx with body %o as %o through its body guard',
    async (body, state, writes, faults) => {
      mocks.credentialCall.mockImplementation(
        ({ isExpectedBody }: CredentialRequest<undefined>): CheckCall =>
          isExpectedBody(body)
            ? LIVE
            : failedWith({ kind: 'invalid_response', status: 200 }),
      );

      expect(await openPasswordResetLinkAction(TOKEN)).toStrictEqual(state);
      expectWrites(writes);
      expect(mocks.reportAuthCallFault.mock.calls).toEqual(faults);
    },
  );

  // The visitor's own answers (dead, rate limited, malformed) and outages are never reported.
  // A refusal (preview, forwarded hop, unknown IP) sent no request to the API.
  it.each([
    [
      '400 AUTH_TOKEN_INVALID',
      apiError(400, 'AUTH_TOKEN_INVALID'),
      { kind: 'dead' },
    ],
    [
      '429 with Retry-After',
      apiError(429, 'TOO_MANY_REQUESTS', 540),
      RATE_LIMITED,
    ],
    [
      '429 without Retry-After',
      apiError(429, 'TOO_MANY_REQUESTS'),
      { kind: 'rate_limited', retryAfterSeconds: null },
    ],
    ['429 AUTH_BUSY', apiError(429, 'AUTH_BUSY', 2), UNAVAILABLE],
    ['503 envelope', apiError(503, 'SERVICE_UNAVAILABLE'), UNAVAILABLE],
    [
      '502 page',
      failedWith({ kind: 'invalid_response', status: 502 }),
      UNAVAILABLE,
    ],
    ['timeout', failedWith({ kind: 'timeout' }), UNAVAILABLE],
    ['network', failedWith({ kind: 'network' }), UNAVAILABLE],
    ['400 VALIDATION_FAILED', apiError(400, 'VALIDATION_FAILED'), UNAVAILABLE],
    [
      'a preview refusal',
      { kind: 'refused', reason: 'preview_deployment' },
      { kind: 'off_on_preview' },
    ],
    // A visitor can send `x-action-forwarded`: never reported.
    [
      'action_forwarded',
      { kind: 'refused', reason: 'action_forwarded' },
      UNAVAILABLE,
    ],
    [
      '403 INTERNAL_KEY_REQUIRED',
      apiError(403, 'INTERNAL_KEY_REQUIRED'),
      UNAVAILABLE,
      'internal_key_refused',
    ],
    [
      'a 200 with a body',
      failedWith({ kind: 'invalid_response', status: 200 }),
      UNAVAILABLE,
      'invalid_response',
    ],
    // M3: a 429 without the envelope has no Retry-After to trust.
    [
      'a 429 without the envelope',
      failedWith({ kind: 'invalid_response', status: 429 }),
      UNAVAILABLE,
      'invalid_response',
    ],
    ['client_ip_unknown', CLIENT_IP_UNKNOWN, UNAVAILABLE],
  ] satisfies [string, CheckCall, object, string?][])(
    'answers %s with the state in its row, 0 writes and its fault report if any',
    async (_, callResult, state, fault?: string) => {
      mocks.credentialCall.mockResolvedValue(callResult);
      const answer = await openPasswordResetLinkAction(TOKEN);

      expect(answer).toStrictEqual(state);
      expect(mocks.credentialCall).toHaveBeenCalledTimes(1);
      expectWrites([]);
      expect(mocks.reportClientIpUnknown.mock.calls).toEqual(
        callResult === CLIENT_IP_UNKNOWN ? [['reset-check']] : [],
      );
      expect(mocks.reportAuthCallFault.mock.calls).toEqual(
        fault === undefined ? [] : [['reset-check', fault]],
      );
      expect(
        JSON.stringify([
          answer,
          mocks.reportClientIpUnknown.mock.calls,
          mocks.reportAuthCallFault.mock.calls,
        ]),
      ).not.toContain(TOKEN);
    },
  );

  it('writes nothing while the check is pending, then exactly once', async () => {
    let answer: (callResult: CheckCall) => void = () => undefined;
    mocks.credentialCall.mockReturnValue(
      new Promise<CheckCall>((resolve) => {
        answer = resolve;
      }),
    );
    const open = openPasswordResetLinkAction(TOKEN);
    await vi.waitFor(() => {
      expect(mocks.credentialCall).toHaveBeenCalledTimes(1);
    });
    expect(mocks.jar.set).not.toHaveBeenCalled();

    answer(LIVE);
    expect(await open).toEqual(READY);
    expectWrites([STORED]);
  });

  // Replay and brute force: each open is one counted check, never a retry, so the API's limit ends them.
  it('checks once per open: three opens are three calls, the third rate limited', async () => {
    mocks.credentialCall
      .mockResolvedValueOnce(LIVE)
      .mockResolvedValueOnce(apiError(400, 'AUTH_TOKEN_INVALID'))
      .mockResolvedValueOnce(apiError(429, 'TOO_MANY_REQUESTS', 540));
    const states = [];
    for (let open = 0; open < 3; open += 1) {
      states.push(await openPasswordResetLinkAction(TOKEN));
    }

    expect(states).toEqual([READY, { kind: 'dead' }, RATE_LIMITED]);
    expect(mocks.credentialCall).toHaveBeenCalledTimes(3);
    expectWrites([STORED]);
  });

  it('lets a configuration error from the check propagate, with no write', async () => {
    const configurationError = new Error('Invalid web configuration');
    mocks.credentialCall.mockRejectedValue(configurationError);

    await expect(openPasswordResetLinkAction(TOKEN)).rejects.toBe(
      configurationError,
    );
    expect(mocks.credentialCall).toHaveBeenCalledTimes(1);
    expectWrites([]);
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
    'refuses Origin %o (CSRF: a foreign site planting its token) with 0 calls and 0 writes, unreported',
    async (origin) => {
      withOrigin(origin);

      expect(await openPasswordResetLinkAction(TOKEN)).toEqual(UNAVAILABLE);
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
  ])('answers dead to %s with 0 calls and 0 writes', async (_, token) => {
    expect(await openPasswordResetLinkAction(token)).toEqual({ kind: 'dead' });
    expectNoSideEffect();
  });

  it('lets a missing WEB_PUBLIC_URL throw before the Origin is read, with no call or write', async () => {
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
