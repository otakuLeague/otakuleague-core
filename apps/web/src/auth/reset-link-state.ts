import type { ActionThrownState } from './action-thrown-state';
import type { CredentialCallResult } from './credential-call';
import type { ResetLinkFragment } from './reset-link-fragment';

/**
 * What the reset link's open action answers (ADR 0021 Addenda 1i, I2 and I3, and 1j, J5). `ready`:
 * the token is stored in the reset cookie; until 1j-b2 wires `openResetLinkStateFrom` into the
 * action it is not checked, after that it means live at check time. `dead`: not of the token shape,
 * or the API's `AUTH_TOKEN_INVALID`; `rate_limited`: the API's 429 for this network, with its
 * Retry-After (never shown as dead); `unavailable`: a cross-origin POST, refused unreported, or a
 * check that answered nothing usable; `off_on_preview`: the credential routes are off on this
 * deployment. Never holds a token.
 */
export type OpenResetLinkState =
  | { readonly kind: 'ready' }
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
 * The check's answer (ADR 0021 Addendum 1j, J5), by error code only: a 2xx is `ready`. No `busy`:
 * check hashes nothing, so an `AUTH_BUSY` is off contract and `unavailable`, like any other refusal,
 * a 429 without the envelope, a body off contract or no answer at all.
 */
export function openResetLinkStateFrom(
  callResult: CredentialCallResult<undefined>,
): OpenResetLinkState {
  if (callResult.kind === 'refused') {
    return callResult.reason === 'preview_deployment'
      ? { kind: 'off_on_preview' }
      : { kind: 'unavailable' };
  }
  const { result } = callResult;
  if (result.ok) {
    return { kind: 'ready' };
  }
  const { failure } = result;
  if (failure.kind !== 'api_error') {
    return { kind: 'unavailable' };
  }
  switch (failure.error.error.code) {
    case 'AUTH_TOKEN_INVALID':
      return { kind: 'dead' };
    case 'TOO_MANY_REQUESTS':
      return {
        kind: 'rate_limited',
        retryAfterSeconds: failure.retryAfterSeconds ?? null,
      };
    default:
      return { kind: 'unavailable' };
  }
}
