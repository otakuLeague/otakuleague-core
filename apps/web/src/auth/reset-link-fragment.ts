import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { wellFormedAuthToken } from './email-link';

/**
 * What the mailed reset link carried when this page loaded (ADR 0021 Addendum 1h). `unusable`: a
 * fragment on the reset path that is not exactly one well-formed `token` (stripped all the same).
 */
export type ResetLinkFragment =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unusable' }
  | { readonly kind: 'token'; readonly token: string };

/** The parts of `window` the gate touches. */
export interface ResetLinkWindow {
  readonly location: {
    readonly pathname: string;
    readonly hash: string;
    reload(): void;
  };
  readonly history: {
    readonly state: unknown;
    replaceState(data: unknown, unused: string, url: string): void;
  };
  addEventListener(type: 'hashchange', listener: () => void): void;
}

const ABSENT: ResetLinkFragment = { kind: 'absent' };

let held: ResetLinkFragment = ABSENT;

function onResetLinkWithFragment(win: ResetLinkWindow): boolean {
  return (
    win.location.pathname === PASSWORD_RESET_LINK.path &&
    win.location.hash !== ''
  );
}

function resetLinkFragmentOf(hash: string): ResetLinkFragment {
  const values = new URLSearchParams(hash.slice(1)).getAll(
    PASSWORD_RESET_LINK.tokenParam,
  );
  const token =
    values.length === 1 ? wellFormedAuthToken(values[0]) : undefined;
  return token === undefined ? { kind: 'unusable' } : { kind: 'token', token };
}

/**
 * Runs once, first, in `instrumentation-client.ts`: before Sentry or the router read the address
 * bar. On the reset path with a fragment, it keeps what the fragment held and replaces the entry
 * with the bare path (query dropped too). A throwing `replaceState` is swallowed: the token is still
 * handed over and nothing is reported (an error event would carry the URL). A fragment typed later
 * on the reset page reloads it, so this runs again. Never throws.
 */
export function captureResetLinkFragment(win: ResetLinkWindow): void {
  win.addEventListener('hashchange', () => {
    if (onResetLinkWithFragment(win)) {
      win.location.reload();
    }
  });
  if (!onResetLinkWithFragment(win)) {
    return;
  }
  held = resetLinkFragmentOf(win.location.hash);
  try {
    win.history.replaceState(win.history.state, '', win.location.pathname);
  } catch {
    // Swallowed on purpose (ADR 0021 Addendum 1h, D3).
  }
}

/** The captured fragment, once; `absent` after that. */
export function takeResetLinkFragment(): ResetLinkFragment {
  const taken = held;
  held = ABSENT;
  return taken;
}
