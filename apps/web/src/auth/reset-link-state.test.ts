// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { API_ERROR_CODES, type ApiErrorCode } from '@otakuleague/shared-types';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ApiFailure } from '../api/client';
import type { CredentialCallResult } from './credential-call';
import type { ResetLinkFragment } from './reset-link-fragment';
import type { ResetTokenFingerprint } from './reset-token-fingerprint-format';
import {
  openResetLinkStateFrom,
  resetLinkStateOf,
  type OpenResetLinkState,
  type ResetLinkState,
} from './reset-link-state';

const TOKEN = 'T'.repeat(43);
const FINGERPRINT = 'b1b93932' as ResetTokenFingerprint;

describe('resetLinkStateOf', () => {
  it.each<[ResetLinkFragment, string]>([
    [{ kind: 'absent' }, 'absent'],
    [{ kind: 'unusable' }, 'dead'],
    [{ kind: 'token', token: TOKEN }, 'opening'],
  ])('maps %o to %s, never with the token', (fragment, kind) => {
    expect(resetLinkStateOf(fragment)).toStrictEqual({ kind });
  });
});

type CheckCall = CredentialCallResult<undefined>;
const failedWith = (failure: ApiFailure): CheckCall => ({
  kind: 'called',
  result: { ok: false, failure },
});
/** The token rides in every message, so a mapper that kept the envelope would show it. */
const apiError = (
  code: ApiErrorCode,
  status: number,
  retryAfterSeconds?: number,
) =>
  failedWith({
    kind: 'api_error',
    status,
    error: {
      error:
        code === 'VALIDATION_FAILED'
          ? {
              code,
              message: TOKEN,
              details: [{ field: 'token', message: TOKEN }],
            }
          : { code, message: TOKEN },
    },
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const refused = (
  reason: Extract<CheckCall, { kind: 'refused' }>['reason'],
): CheckCall => ({ kind: 'refused', reason });

const DECIDING_CODES: readonly ApiErrorCode[] = [
  'AUTH_TOKEN_INVALID',
  'TOO_MANY_REQUESTS',
];

describe('openResetLinkStateFrom', () => {
  it.each<[string, CheckCall, OpenResetLinkState]>([
    [
      'a 204',
      { kind: 'called', result: { ok: true, data: undefined } },
      { kind: 'ready', fingerprint: FINGERPRINT },
    ],
    [
      'AUTH_TOKEN_INVALID',
      apiError('AUTH_TOKEN_INVALID', 400),
      { kind: 'dead' },
    ],
    [
      'TOO_MANY_REQUESTS with Retry-After',
      apiError('TOO_MANY_REQUESTS', 429, 540),
      { kind: 'rate_limited', retryAfterSeconds: 540 },
    ],
    [
      'TOO_MANY_REQUESTS without Retry-After',
      apiError('TOO_MANY_REQUESTS', 429),
      { kind: 'rate_limited', retryAfterSeconds: null },
    ],
    [
      'a preview refusal',
      refused('preview_deployment'),
      { kind: 'off_on_preview' },
    ],
  ])('maps %s', (_, callResult, state) => {
    const answer = openResetLinkStateFrom(callResult, FINGERPRINT);
    expect(answer).toStrictEqual(state);
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  // ADR 0021 Addendum 1k, L1: the form binds to the value this tab's open answered, so the mapper
  // passes it on as given and never makes one up. Every other row is a strict match, so no other
  // state carries the key.
  it.each(['00000000', 'ffffffff', '56d99925'])(
    'gives ready exactly the fingerprint %o it was handed',
    (fingerprint) => {
      expect(
        openResetLinkStateFrom(
          { kind: 'called', result: { ok: true, data: undefined } },
          fingerprint as ResetTokenFingerprint,
        ),
      ).toStrictEqual({ kind: 'ready', fingerprint });
    },
  );

  // No `busy`: check hashes nothing, so AUTH_BUSY is off contract (and never retried). A deciding
  // code at a status the route never sends decides nothing (security review M1).
  it.each<[string, CheckCall]>([
    ['AUTH_BUSY', apiError('AUTH_BUSY', 429, 1)],
    ['AUTH_TOKEN_INVALID at 429', apiError('AUTH_TOKEN_INVALID', 429, 60)],
    ['AUTH_TOKEN_INVALID at 503', apiError('AUTH_TOKEN_INVALID', 503)],
    ['TOO_MANY_REQUESTS at 400', apiError('TOO_MANY_REQUESTS', 400, 60)],
    ['VALIDATION_FAILED', apiError('VALIDATION_FAILED', 400)],
    ['BAD_REQUEST', apiError('BAD_REQUEST', 400)],
    ['UNAUTHORIZED', apiError('UNAUTHORIZED', 401)],
    ['INTERNAL_KEY_REQUIRED', apiError('INTERNAL_KEY_REQUIRED', 403)],
    ['SERVICE_UNAVAILABLE', apiError('SERVICE_UNAVAILABLE', 503)],
    ['a network failure', failedWith({ kind: 'network' })],
    ['a timeout', failedWith({ kind: 'timeout' })],
    [
      'a 2xx with a body',
      failedWith({ kind: 'invalid_response', status: 200 }),
    ],
    [
      'a 429 without the envelope',
      failedWith({ kind: 'invalid_response', status: 429 }),
    ],
    ['an unknown client IP', refused('client_ip_unknown')],
    ['a forwarded action', refused('action_forwarded')],
    ...API_ERROR_CODES.filter((code) => !DECIDING_CODES.includes(code)).map(
      (code): [string, CheckCall] => [
        `${code} answered as a 429`,
        apiError(code, 429, 60),
      ],
    ),
  ])('maps %s to unavailable', (_, callResult) => {
    expect(openResetLinkStateFrom(callResult, FINGERPRINT)).toStrictEqual({
      kind: 'unavailable',
    });
  });

  // The client hook imports this module by value: a value import of `credential-call` would pull
  // the credential call (internal key, client IP) into the browser bundle.
  it('imports only types, and re-exports or loads nothing', () => {
    const source = readFileSync(
      path.join(__dirname, 'reset-link-state.ts'),
      'utf8',
    );
    const imports = [
      ...source.matchAll(
        /^import\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm,
      ),
    ].map(([, typeOnly, from]) => `${typeOnly ?? ''}${from}`);
    expect(imports).toHaveLength(source.match(/^import\b/gm)?.length ?? 0);
    expect(imports.sort()).toEqual([
      'type ./action-thrown-state',
      'type ./credential-call',
      'type ./reset-link-fragment',
      'type ./reset-token-fingerprint-format',
    ]);
    expect(source).not.toMatch(/^\s*export\b[^;]*?\bfrom\s*['"]/m);
    expect(source).not.toMatch(/\bimport\s*\(/);
  });
});

// Every key of every variant, and every type `retryAfterSeconds` and `fingerprint` take.
type KeysOf<State> = State extends unknown ? keyof State : never;
type RetryAfterOf<State> = State extends { readonly retryAfterSeconds: infer V }
  ? V
  : never;
type FingerprintOf<State> = State extends { readonly fingerprint: infer V }
  ? V
  : never;
type KindsWith<State, Key extends PropertyKey> = State extends {
  readonly kind: infer Kind;
}
  ? Key extends keyof State
    ? Kind
    : never
  : never;

describe('ResetLinkState', () => {
  it('holds only a kind, a numeric or null retryAfterSeconds and the fingerprint brand on ready, so never a token (checked by typecheck)', () => {
    expectTypeOf<KeysOf<ResetLinkState>>().toEqualTypeOf<
      'kind' | 'retryAfterSeconds' | 'fingerprint'
    >();
    expectTypeOf<RetryAfterOf<ResetLinkState>>().toEqualTypeOf<number | null>();
    expectTypeOf<
      FingerprintOf<ResetLinkState>
    >().toEqualTypeOf<ResetTokenFingerprint>();
    expectTypeOf<
      KindsWith<ResetLinkState, 'fingerprint'>
    >().toEqualTypeOf<'ready'>();
  });
});
