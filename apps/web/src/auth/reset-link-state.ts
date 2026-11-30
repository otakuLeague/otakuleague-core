import type { ActionThrownState } from './action-thrown-state';
import type { ResetLinkFragment } from './reset-link-fragment';

/**
 * What the reset link's open action answers (ADR 0021 Addendum 1i, I2 and I3). `ready`: the token is
 * stored in the reset cookie, not checked yet (1j-b adds the check); `dead`: not of the token shape,
 * nothing written; `unavailable`: a cross-origin POST, refused unreported; `off_on_preview`: the
 * credential routes are off on this deployment. Never holds a token.
 */
export type OpenResetLinkState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'dead' }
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
