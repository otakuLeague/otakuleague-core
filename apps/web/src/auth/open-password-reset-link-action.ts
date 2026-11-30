'use server';

import { cookies, headers } from 'next/headers';
import { resetCookie } from './auth-cookies';
import { credentialRoutesOff } from './credential-call';
import { wellFormedAuthToken } from './email-link';
import type { OpenResetLinkState } from './reset-link-state';
import { isSameOrigin, readWebPublicUrl } from './web-public-url';

/**
 * The one POST the reset page sends when its link opens (ADR 0021 Addendum 1i, I1 and I2): it only
 * stores the mailed token. Order: preview → `off_on_preview` before anything is read; `isSameOrigin`
 * before the argument is looked at (missing, `null` or foreign: `unavailable`, unreported); not a
 * string of the token shape → `dead` with 0 writes; else exactly one write of the reset cookie and
 * `ready` (stored, not checked). The same answer for every well-formed token, so it tells a guesser
 * nothing. It spends nothing: no cookie read, no API call, no redirect, no report, no try/catch (a
 * configuration error must surface), and it stores the mailed token itself, so the link opens again.
 */
export async function openPasswordResetLinkAction(
  token: unknown,
): Promise<OpenResetLinkState> {
  if (credentialRoutesOff(process.env)) {
    return { kind: 'off_on_preview' };
  }
  const webPublicUrl = readWebPublicUrl(process.env);
  if (!isSameOrigin((await headers()).get('origin'), webPublicUrl)) {
    return { kind: 'unavailable' };
  }
  const resetToken =
    typeof token === 'string' ? wellFormedAuthToken(token) : undefined;
  if (resetToken === undefined) {
    return { kind: 'dead' };
  }
  const { name, options } = resetCookie(webPublicUrl);
  (await cookies()).set(name, resetToken, options);
  return { kind: 'ready' };
}
