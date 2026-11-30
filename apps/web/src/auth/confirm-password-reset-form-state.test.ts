// @vitest-environment node
import { API_ERROR_CODES, type ApiErrorCode } from '@otakuleague/shared-types';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ApiFailure } from '../api/client';
import {
  confirmPasswordResetStateFrom,
  readConfirmPasswordResetFields,
  type ConfirmPasswordResetFields,
  type ConfirmPasswordResetFormState,
} from './confirm-password-reset-form-state';
import type { CredentialCallResult } from './credential-call';
import type { ResetTokenFingerprint } from './reset-token-fingerprint-format';

const FINGERPRINT = 'b1b93932';
const PASSWORD = '  Pass Word 7 ';
/** A secret rides in every message, so a mapper that kept the envelope would show it. */
const SECRET = 'T'.repeat(43);

type Values = readonly (string | Blob)[];
/** Each value appended in order, so a repeated name is sent twice. */
const submit = (fingerprints: Values, passwords: Values = [PASSWORD]) => {
  const formData = new FormData();
  for (const value of fingerprints) formData.append('fingerprint', value);
  for (const value of passwords) formData.append('password', value);
  return formData;
};

describe('readConfirmPasswordResetFields', () => {
  // The bound counts UTF-16 units: 512 emoji are 1,024 units.
  it.each(['p', PASSWORD, 'p'.repeat(1024), '😀'.repeat(512)])(
    'keeps one fingerprint and the password %o exactly as typed',
    (password) => {
      expect(
        readConfirmPasswordResetFields(submit([FINGERPRINT], [password])),
      ).toStrictEqual({ fingerprint: FINGERPRINT, password });
    },
  );

  // Addendum 1k, L2: two values are no fingerprint, even equal ones (`get` takes the first).
  it.each<[string, Values]>([
    ['no fingerprint field', []],
    ['two equal values', [FINGERPRINT, FINGERPRINT]],
    ['7 characters', ['b1b9393']],
    ['upper case', ['B1B93932']],
    ['a padded value', [` ${FINGERPRINT}`]],
    ['a file', [new File([FINGERPRINT], 'f.txt')]],
  ])('reads no fingerprint from %s, the password kept', (_, fingerprints) => {
    expect(readConfirmPasswordResetFields(submit(fingerprints))).toStrictEqual({
      fingerprint: undefined,
      password: PASSWORD,
    });
  });

  it.each<[string, Values]>([
    ['no password field', []],
    ['an empty password', ['']],
    ['one unit over the bound', ['p'.repeat(1025)]],
    ['513 emoji, 1,026 units', ['😀'.repeat(513)]],
    ['a file', [new File([SECRET], 'p.txt')]],
  ])('reads no password from %s, the fingerprint kept', (_, passwords) => {
    expect(
      readConfirmPasswordResetFields(submit([FINGERPRINT], passwords)),
    ).toStrictEqual({ fingerprint: FINGERPRINT, password: undefined });
  });

  it.each<[string, unknown]>([
    ['a string body', `fingerprint=${FINGERPRINT}&password=hunter22`],
    ['a plain object', { fingerprint: FINGERPRINT, password: 'hunter22' }],
    ['URLSearchParams', new URLSearchParams({ fingerprint: FINGERPRINT })],
    ['null', null],
    ['nothing', undefined],
  ])('reads nothing from %s', (_, formData) => {
    expect(readConfirmPasswordResetFields(formData)).toStrictEqual({
      fingerprint: undefined,
      password: undefined,
    });
  });
});

type ConfirmCall = CredentialCallResult<undefined>;
const failedWith = (failure: ApiFailure): ConfirmCall => ({
  kind: 'called',
  result: { ok: false, failure },
});
/** A `VALIDATION_FAILED` names `newPassword` unless told otherwise, so only the status decides. */
const apiError = (
  code: ApiErrorCode,
  status: number,
  retryAfterSeconds?: number,
  fields: readonly string[] = ['newPassword'],
) =>
  failedWith({
    kind: 'api_error',
    status,
    error: {
      error:
        code === 'VALIDATION_FAILED'
          ? {
              code,
              message: SECRET,
              details: fields.map((field) => ({ field, message: SECRET })),
            }
          : { code, message: SECRET },
    },
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const offContract = (status: number) =>
  failedWith({ kind: 'invalid_response', status });
const refused = (
  reason: Extract<ConfirmCall, { kind: 'refused' }>['reason'],
): ConfirmCall => ({ kind: 'refused', reason });
const waiting = (
  kind: 'rate_limited' | 'busy',
  retryAfterSeconds: number | null,
): ConfirmPasswordResetFormState => ({ kind, retryAfterSeconds });

describe('confirmPasswordResetStateFrom', () => {
  it.each<
    [ApiErrorCode, number, number | undefined, ConfirmPasswordResetFormState]
  >([
    ['AUTH_TOKEN_INVALID', 400, undefined, { kind: 'dead' }],
    ['VALIDATION_FAILED', 400, undefined, { kind: 'invalid_password' }],
    ['TOO_MANY_REQUESTS', 429, 540, waiting('rate_limited', 540)],
    ['TOO_MANY_REQUESTS', 429, undefined, waiting('rate_limited', null)],
    ['AUTH_BUSY', 429, 1, waiting('busy', 1)],
    ['AUTH_BUSY', 429, undefined, waiting('busy', null)],
  ])('maps %s at %i, Retry-After %o', (code, status, seconds, state) => {
    expect(
      confirmPasswordResetStateFrom(apiError(code, status, seconds)),
    ).toStrictEqual(state);
  });

  it('maps an empty 2xx to changed', () => {
    expect(
      confirmPasswordResetStateFrom({
        kind: 'called',
        result: { ok: true, data: undefined },
      }),
    ).toStrictEqual({ kind: 'changed' });
  });

  it('maps a preview refusal and a 400 naming both fields', () => {
    const calls: readonly ConfirmCall[] = [
      refused('preview_deployment'),
      apiError('VALIDATION_FAILED', 400, undefined, ['token', 'newPassword']),
    ];
    expect(
      calls.map((call) => confirmPasswordResetStateFrom(call)),
    ).toStrictEqual([{ kind: 'off_on_preview' }, { kind: 'invalid_password' }]);
  });

  // Only a 4xx proves nothing changed: a deciding code at another 4xx decides nothing (M1).
  it.each<[string, ConfirmCall]>([
    ['an unknown client IP', refused('client_ip_unknown')],
    ['a forwarded action', refused('action_forwarded')],
    ['AUTH_TOKEN_INVALID at 429', apiError('AUTH_TOKEN_INVALID', 429, 60)],
    ['TOO_MANY_REQUESTS at 400', apiError('TOO_MANY_REQUESTS', 400)],
    ['AUTH_BUSY at 400', apiError('AUTH_BUSY', 400)],
    ['VALIDATION_FAILED at 429', apiError('VALIDATION_FAILED', 429, 60)],
    [
      'a 400 naming only token',
      apiError('VALIDATION_FAILED', 400, undefined, ['token']),
    ],
    ['403 INTERNAL_KEY_REQUIRED', apiError('INTERNAL_KEY_REQUIRED', 403)],
    ...[400, 429, 499].map((status): [string, ConfirmCall] => [
      `a ${String(status)} off contract`,
      offContract(status),
    ]),
    ...API_ERROR_CODES.map((code): [string, ConfirmCall] => [
      `${code} at 404`,
      apiError(code, 404),
    ]),
  ])('maps %s to unavailable', (_, callResult) => {
    expect(confirmPasswordResetStateFrom(callResult)).toStrictEqual({
      kind: 'unavailable',
    });
  });

  // A lost COMMIT acknowledgement is a 503 with the password changed (1g): never "nothing happened".
  it.each<[string, ConfirmCall]>([
    ['a network failure', failedWith({ kind: 'network' })],
    ['a timeout', failedWith({ kind: 'timeout' })],
    ...[101, 200, 302, 399, 400.5, 500, 502, NaN].map(
      (status): [string, ConfirmCall] => [
        `a ${String(status)} off contract`,
        offContract(status),
      ],
    ),
    ...API_ERROR_CODES.map((code): [string, ConfirmCall] => [
      `${code} at 503`,
      apiError(code, 503),
    ]),
  ])('maps %s to outcome_unknown', (_, callResult) => {
    expect(confirmPasswordResetStateFrom(callResult)).toStrictEqual({
      kind: 'outcome_unknown',
    });
  });
});

// Every key of every variant, and every type `retryAfterSeconds` takes.
type KeysOf<State> = State extends unknown ? keyof State : never;
type RetryAfterOf<State> = State extends { readonly retryAfterSeconds: infer V }
  ? V
  : never;
type KindsWith<State, Key extends PropertyKey> = State extends {
  readonly kind: infer Kind;
}
  ? Key extends keyof State
    ? Kind
    : never
  : never;

describe('ConfirmPasswordResetFormState', () => {
  it('has the 11 kinds of L3 and holds only a kind and a numeric or null retryAfterSeconds, so never a token or a password (checked by typecheck)', () => {
    expectTypeOf<ConfirmPasswordResetFormState['kind']>().toEqualTypeOf<
      | 'idle'
      | 'changed'
      | 'dead'
      | 'link_missing'
      | 'link_changed'
      | 'invalid_password'
      | 'rate_limited'
      | 'busy'
      | 'outcome_unknown'
      | 'unavailable'
      | 'off_on_preview'
    >();
    expectTypeOf<KeysOf<ConfirmPasswordResetFormState>>().toEqualTypeOf<
      'kind' | 'retryAfterSeconds'
    >();
    expectTypeOf<RetryAfterOf<ConfirmPasswordResetFormState>>().toEqualTypeOf<
      number | null
    >();
    expectTypeOf<
      KindsWith<ConfirmPasswordResetFormState, 'retryAfterSeconds'>
    >().toEqualTypeOf<'rate_limited' | 'busy'>();
    expectTypeOf<ConfirmPasswordResetFields>().toEqualTypeOf<{
      readonly fingerprint: ResetTokenFingerprint | undefined;
      readonly password: string | undefined;
    }>();
  });
});
