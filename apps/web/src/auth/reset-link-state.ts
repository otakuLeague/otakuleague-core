import type { ActionThrownState } from './action-thrown-state';
import type { CredentialCallResult } from './credential-call';
import type { ResetLinkFragment } from './reset-link-fragment';
import type { ResetTokenFingerprint } from './reset-token-fingerprint-format';

/**
 * What the reset link's open action answers (ADR 0021 Addenda 1i, I2 and I3, 1j, J5 and K1, and
 * 1k, L1). Before any call: `dead` for a token of the wrong shape, `unavailable` for a cross-origin
 * POST (refused unreported), `off_on_preview` when the credential routes are off. Then the check
 * gives the rest through `openResetLinkStateFrom`: `ready` live at check time (and only then
 * stored), with the fingerprint of the token it checked for the reset form to send back, `dead` its
 * `AUTH_TOKEN_INVALID`, `rate_limited` its 429 with Retry-After (never shown as dead), `unavailable`
 * any other answer. `ready` is never proof at confirm time: the token can be used, replaced or
 * expire first. Never holds a token.
 */
export type OpenResetLinkState =
  | {
      readonly kind: 'ready';
      readonly fingerprint: ResetTokenFingerprint;
    }
  | { readonly kind: 'dead' }
  | {
      readonly kind: 'rate_limited';
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'off_on_preview' };

/**
 * What the reset page knows about its link: `opening` until the action answers (also the server
 * and no-JavaScript render), `absent` when the page was not opened from a link or already took it,
 * the action's answer, or `throttled`/`failed` after the action threw. Never holds a token.
 */
export type ResetLinkState =
  | { readonly kind: 'opening' }
  | { readonly kind: 'absent' }
  | OpenResetLinkState
  | ActionThrownState;

/** The state the captured fragment gives before any POST: an unusable fragment is dead at once. */
export function resetLinkStateOf(fragment: ResetLinkFragment): ResetLinkState {
  switch (fragment.kind) {
    case 'absent':
      return { kind: 'absent' };
    case 'unusable':
      return { kind: 'dead' };
    case 'token':
      return { kind: 'opening' };
  }
}

/**
 * The check's answer (ADR 0021 Addendum 1j, J5) by error code and status together: a 2xx is
 * `ready`, only a 400 `AUTH_TOKEN_INVALID` is `dead` and only a 429 `TOO_MANY_REQUESTS` is
 * `rate_limited`. Anything else is `unavailable`, never dead: an `AUTH_BUSY` (check hashes nothing,
 * so it is off contract), a code at a status the route never sends, a 429 without the envelope, a
 * body off contract or no answer at all. Only `ready` carries `fingerprint`, exactly as given.
 */
export function openResetLinkStateFrom(
  callResult: CredentialCallResult<undefined>,
  fingerprint: ResetTokenFingerprint,
): OpenResetLinkState {
  if (callResult.kind === 'refused') {
    return callResult.reason === 'preview_deployment'
      ? { kind: 'off_on_preview' }
      : { kind: 'unavailable' };
  }
  const { result } = callResult;
  if (result.ok) {
    return { kind: 'ready', fingerprint };
  }
  const { failure } = result;
  if (failure.kind !== 'api_error') {
    return { kind: 'unavailable' };
  }
  const { code } = failure.error.error;
  if (failure.status === 400 && code === 'AUTH_TOKEN_INVALID') {
    return { kind: 'dead' };
  }
  if (failure.status === 429 && code === 'TOO_MANY_REQUESTS') {
    return {
      kind: 'rate_limited',
      retryAfterSeconds: failure.retryAfterSeconds ?? null,
    };
  }
  return { kind: 'unavailable' };
}
