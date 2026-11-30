import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import type { NextConfig } from 'next';

type HeaderRule = Awaited<
  ReturnType<NonNullable<NextConfig['headers']>>
>[number];

/**
 * No page renders inside a frame (ADR 0015 Addendum 1f-iv-c2, F9): the header holds a sign-out
 * form on every page, so a framing site could trick a click on it. The policy holds
 * `frame-ancestors` only and restricts nothing else (a full policy is its own ticket);
 * `X-Frame-Options` repeats it for older browsers.
 */
export const FRAME_DENY_RULE: HeaderRule = {
  source: '/:path*',
  headers: [
    { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
    { key: 'X-Frame-Options', value: 'DENY' },
  ],
};

/**
 * The reset link's page and the steps below it get their own browsing context group (ADR 0021
 * Addendum 1j, K2 for W1): a page on another origin that opened or navigated the tab loses its
 * handle (it reads `closed`), so it cannot load the link again and again without a new gesture,
 * each load spending the IP's `password-reset-token` counter that confirm shares. Nothing on these
 * pages opens a popup or reads `opener`. Only a real browser proves the effect (gate a exit check).
 * The policy belongs to the document, so it stays through client-side navigations away from the
 * reset page: a popup flow opened later from that document (such as OTA-179's Google sign-in) has
 * no opener link until a full document load.
 */
export const RESET_LINK_OPENER_RULE: HeaderRule = {
  source: `${PASSWORD_RESET_LINK.path}/:path*`,
  headers: [{ key: 'Cross-Origin-Opener-Policy', value: 'same-origin' }],
};
