import { PASSWORD_RESET_LINK, isSessionToken } from '@otakuleague/shared-types';

/**
 * What the mailed reset link carried when this page loaded (ADR 0021 Addendum 1h). `unusable`: a
 * fragment or query on the reset path without exactly one `token` value of the auth token shape
 * (43 base64url characters); other keys are tolerated (mail rewriters add them).
 */
export type ResetLinkFragment =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unusable' }
  | { readonly kind: 'token'; readonly token: string };

/** The parts of `window` the gate touches. */
export interface ResetLinkWindow {
  readonly location: {
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
    reload(): void;
  };
  readonly history: {
    readonly state: unknown;
    replaceState(data: unknown, unused: string, url: string): void;
  };
  addEventListener(type: 'hashchange' | 'pagehide', listener: () => void): void;
}

const ABSENT: ResetLinkFragment = { kind: 'absent' };
const { path, tokenParam } = PASSWORD_RESET_LINK;
/** The token's 43 base64url characters anywhere in a raw hash (Addendum 1j, J4): a mangled link. */
const TOKEN_SHAPED_RUN = /[A-Za-z0-9_-]{43}/;

let held: ResetLinkFragment = ABSENT;
let page: ResetLinkWindow['location'] | undefined;

function resetLinkFragmentOf(hash: string): ResetLinkFragment {
  const values = new URLSearchParams(hash.slice(1)).getAll(tokenParam);
  const token = values[0];
  return values.length === 1 && token !== undefined && isSessionToken(token)
    ? { kind: 'token', token }
    : { kind: 'unusable' };
}

/** A hash that may carry a link: a `token` key (1h), or a token-shaped run without one (1j). */
function mayHoldLink(hash: string): boolean {
  return (
    new URLSearchParams(hash.slice(1)).has(tokenParam) ||
    TOKEN_SHAPED_RUN.test(hash)
  );
}

/**
 * Runs once, first, in `instrumentation-client.ts`: before Sentry or the router read the address
 * bar. On the reset path with a fragment or a query, it keeps what the fragment held and replaces
 * the entry with the bare path. A throwing `replaceState` is swallowed: the token is still handed
 * over and nothing is reported (an error event would carry the URL). A hash that may hold a link
 * (a `token` key, or a run of 43 base64url characters) arriving later on exactly the reset page
 * reloads it, so this runs again and strips it; `pagehide` drops what is held. Never throws.
 */
export function captureResetLinkFragment(win: ResetLinkWindow): void {
  page = win.location;
  win.addEventListener('hashchange', () => {
    const { pathname, hash } = win.location;
    if (pathname === path && mayHoldLink(hash)) {
      win.location.reload();
    }
  });
  win.addEventListener('pagehide', () => {
    held = ABSENT;
  });
  const { pathname, search, hash } = win.location;
  if (pathname !== path || (search === '' && hash === '')) {
    return;
  }
  held = resetLinkFragmentOf(hash);
  try {
    win.history.replaceState(win.history.state, '', pathname);
  } catch {
    // Swallowed on purpose (ADR 0021 Addendum 1h, D3).
  }
}

/**
 * The captured fragment, once, and only while the page is still on the reset path; `absent` after
 * that. Its one caller (1i) takes it once on first mount in an effect guarded against StrictMode's
 * second run (never in render or a `useState` initialiser) and hands it at once to the reset cookie.
 */
export function takeResetLinkFragment(): ResetLinkFragment {
  const taken = held;
  held = ABSENT;
  return page?.pathname === path ? taken : ABSENT;
}
