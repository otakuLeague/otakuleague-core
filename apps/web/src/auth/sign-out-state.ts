import type { ActionThrownState } from './action-thrown-state';

/**
 * The sign-out form's state (ADR 0015 Addendum 1f-iv-c2). `refused` is the action's one answer (a
 * preview, or an `Origin` that is not `WEB_PUBLIC_URL`'s); `failed` and `throttled` are never
 * returned by the action, only set by the form's error boundary (a throw, or no answer; `throttled`
 * when the proxy's 429 refused the POST, OTA-207). Success is a redirect, not a state.
 */
export type SignOutFormState =
  { readonly kind: 'idle' } | { readonly kind: 'refused' } | ActionThrownState;
