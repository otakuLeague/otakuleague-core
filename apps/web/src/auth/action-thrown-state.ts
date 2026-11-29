import { ACTION_THROTTLED_TEXT } from './action-throttle-text';

/**
 * What a form's error boundary (`ActionFormBoundary`) mounts the form in after its Server Action
 * threw or never answered (ADR 0015 Addenda 1f-iv-c2 and OTA-207). Never returned by an action:
 * `throttled` when the proxy's 429 refused the POST, `failed` for anything else (offline, or a stale
 * action id after a deploy, which only a reload clears).
 */
export type ActionThrownState =
  { readonly kind: 'failed' } | { readonly kind: 'throttled' };

/**
 * What a throw from a form's Server Action means (call after `unstable_rethrow`). Next's client
 * turns the throttle's 429 `text/plain` answer into `new Error(body)`, so only that exact message is
 * `throttled`; anything else is `failed`.
 */
export function actionThrownStateFrom(error: unknown): ActionThrownState {
  return error instanceof Error && error.message === ACTION_THROTTLED_TEXT
    ? { kind: 'throttled' }
    : { kind: 'failed' };
}
