'use client';

import { startTransition, useEffect, useRef, useState } from 'react';
import { actionThrownStateFrom } from './action-thrown-state';
import { openPasswordResetLinkAction } from './open-password-reset-link-action';
import { takeResetLinkFragment } from './reset-link-fragment';
import { resetLinkStateOf, type ResetLinkState } from './reset-link-state';

/**
 * The reset page's link (ADR 0021 Addendum 1i, I4): the one taker of the captured fragment and the
 * one caller of its open action. One effect takes the fragment once per mount, guarded by a ref that
 * survives StrictMode's second run and an `<Activity>` hide (no cleanup flag: it would drop the
 * first run's answer), and posts only a `token` fragment. The token lives only in that effect and
 * the action's argument: no application state, prop, ref, DOM node, URL or storage holds it. A throw
 * (the proxy throttle, offline, a stale action id) is `throttled` or `failed`, never retried: the
 * page no longer holds the token, and the mailed link opens again. `opening` on the server and before the effect; a fresh mount in the
 * same document reads `absent`.
 */
export function useResetLink(): ResetLinkState {
  const [resetLinkState, setResetLinkState] = useState<ResetLinkState>({
    kind: 'opening',
  });
  const taken = useRef(false);
  useEffect(() => {
    if (taken.current) {
      return;
    }
    taken.current = true;
    const fragment = takeResetLinkFragment();
    if (fragment.kind !== 'token') {
      startTransition(() => setResetLinkState(resetLinkStateOf(fragment)));
      return;
    }
    startTransition(async () => {
      try {
        const answer = await openPasswordResetLinkAction(fragment.token);
        startTransition(() => setResetLinkState(answer));
      } catch (error) {
        // No `unstable_rethrow`: the action never redirects. A later redirect (1j, 1k) must add it.
        startTransition(() => setResetLinkState(actionThrownStateFrom(error)));
      }
    });
  }, []);
  return resetLinkState;
}
