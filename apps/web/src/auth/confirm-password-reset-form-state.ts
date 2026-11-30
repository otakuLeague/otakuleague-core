import { PASSWORD_RAW_MAX } from '@otakuleague/shared-types';
import type { ApiFailure } from '../api/client';
import type { CredentialCallResult } from './credential-call';
import {
  resetTokenFingerprintFrom,
  type ResetTokenFingerprint,
} from './reset-token-fingerprint-format';

/**
 * What the reset form shows (ADR 0021 Addendum 1k, L3): `idle` before the first submit, then one
 * instruction per answer. `changed` and `dead` are final for the token; `link_missing` (no usable
 * token in the reset cookie: open the emailed link again, never "dead") and `link_changed` (the
 * cookie holds another link opened in this browser) refuse before any call; `invalid_password` is
 * the member's to fix; `rate_limited` and `busy` keep Retry-After; `outcome_unknown` may hide a
 * committed change (try the new password first); `unavailable` changed nothing. Never holds the
 * token or the password.
 */
export type ConfirmPasswordResetFormState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'changed' }
  | { readonly kind: 'dead' }
  | { readonly kind: 'link_missing' }
  | { readonly kind: 'link_changed' }
  | { readonly kind: 'invalid_password' }
  | {
      readonly kind: 'rate_limited';
      readonly retryAfterSeconds: number | null;
    }
  | {
      readonly kind: 'busy';
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'outcome_unknown' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'off_on_preview' };

/** The form's two fields, each usable as sent or nothing. The token is never a form field (C2). */
export interface ConfirmPasswordResetFields {
  readonly fingerprint: ResetTokenFingerprint | undefined;
  readonly password: string | undefined;
}

/**
 * The fields of one confirm submit (L2). `fingerprint`: exactly one value, and that one exactly 8
 * lower-case hex characters, else nothing (two values are no fingerprint, even equal ones).
 * `password`: exactly as typed, 1 to `PASSWORD_RAW_MAX` UTF-16 units (the API's raw bound; the
 * password rules stay the API's), else nothing. A forged action call can pass anything, so the
 * argument is checked to be a FormData first.
 */
export function readConfirmPasswordResetFields(
  formData: unknown,
): ConfirmPasswordResetFields {
  if (!(formData instanceof FormData)) {
    return { fingerprint: undefined, password: undefined };
  }
  const fingerprints = formData.getAll('fingerprint');
  const password = formData.get('password');
  return {
    fingerprint:
      fingerprints.length === 1
        ? resetTokenFingerprintFrom(fingerprints[0])
        : undefined,
    password:
      typeof password === 'string' &&
      password.length > 0 &&
      password.length <= PASSWORD_RAW_MAX
        ? password
        : undefined,
  };
}

/**
 * The confirm answer by status and code together (L4, security review M1), first match wins. A
 * refusal before any request is `off_on_preview` on a preview, else `unavailable`; a 2xx that
 * passed the no-body guard is `changed`. Only a 4xx proves nothing changed (a lost COMMIT
 * acknowledgement is a 503 with the password changed), so a network failure, a timeout and every
 * status outside 400–499 that is not an empty 2xx (1xx, 3xx and a 2xx with a body included) are
 * `outcome_unknown`. Within 4xx: only a 400 `AUTH_TOKEN_INVALID` is `dead`, a 400
 * `VALIDATION_FAILED` naming `newPassword` is `invalid_password`, a 429 `TOO_MANY_REQUESTS` is
 * `rate_limited` and a 429 `AUTH_BUSY` is `busy`, both with Retry-After (each attempt spends the
 * shared counter); any other 4xx, with or without the envelope, is `unavailable`.
 */
export function confirmPasswordResetStateFrom(
  callResult: CredentialCallResult<undefined>,
): ConfirmPasswordResetFormState {
  if (callResult.kind === 'refused') {
    return callResult.reason === 'preview_deployment'
      ? { kind: 'off_on_preview' }
      : { kind: 'unavailable' };
  }
  const { result } = callResult;
  return result.ok ? { kind: 'changed' } : failureStateFrom(result.failure);
}

function failureStateFrom(failure: ApiFailure): ConfirmPasswordResetFormState {
  if (
    failure.kind === 'network' ||
    failure.kind === 'timeout' ||
    !isClientErrorStatus(failure.status)
  ) {
    return { kind: 'outcome_unknown' };
  }
  if (failure.kind === 'invalid_response') {
    return { kind: 'unavailable' };
  }
  const { status, retryAfterSeconds } = failure;
  const { error } = failure.error;
  if (status === 400 && error.code === 'AUTH_TOKEN_INVALID') {
    return { kind: 'dead' };
  }
  if (
    status === 400 &&
    error.code === 'VALIDATION_FAILED' &&
    error.details.some(({ field }) => field === 'newPassword')
  ) {
    return { kind: 'invalid_password' };
  }
  if (status === 429 && error.code === 'TOO_MANY_REQUESTS') {
    return {
      kind: 'rate_limited',
      retryAfterSeconds: retryAfterSeconds ?? null,
    };
  }
  if (status === 429 && error.code === 'AUTH_BUSY') {
    return { kind: 'busy', retryAfterSeconds: retryAfterSeconds ?? null };
  }
  return { kind: 'unavailable' };
}

/** Only a whole 400–499 proves nothing changed; anything else, NaN included, may hide a change. */
function isClientErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 499;
}
