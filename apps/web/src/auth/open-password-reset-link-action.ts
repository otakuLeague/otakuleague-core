'use server';

import type { PasswordResetCheckRequest } from '@otakuleague/shared-types';
import { cookies, headers } from 'next/headers';
import { resetCookie } from './auth-cookies';
import {
  authCallFaultOf,
  reportAuthCallFault,
  reportClientIpUnknown,
} from './auth-reports';
import { credentialCall, credentialRoutesOff } from './credential-call';
import { wellFormedAuthToken } from './email-link';
import {
  openResetLinkStateFrom,
  type OpenResetLinkState,
} from './reset-link-state';
import { resetTokenFingerprintOf } from './reset-token-fingerprint';
import { isSameOrigin, readWebPublicUrl } from './web-public-url';

/**
 * The one POST the reset page sends when its link opens (ADR 0021 Addenda 1i and 1j, K1): it checks
 * the mailed token, then stores it only if it is live. Order: preview → `off_on_preview` before
 * anything is read; `isSameOrigin` before the argument is looked at (missing, `null` or foreign:
 * `unavailable`, unreported); not a string of the token shape → `dead`; all three with 0 calls and
 * 0 writes. Then exactly one `POST /auth/password-reset/check`, never retried (it spends the IP's
 * `password-reset-token` counter, which confirm shares); `client_ip_unknown` and faults are reported
 * as `reset-check`, never the visitor's 400 or 429. Nothing is written before the answer, then one
 * reset cookie for `ready` and nothing otherwise: a dead answer never clears another tab's cookie
 * (W2). `ready` carries the fingerprint of this token (1k, L1), never the token. No cookie read,
 * redirect or try/catch: a configuration error surfaces with nothing stored.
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
  const callResult = await credentialCall({
    path: '/auth/password-reset/check',
    body: { token: resetToken } satisfies PasswordResetCheckRequest,
    isExpectedBody: isNoContent,
  });
  if (
    callResult.kind === 'refused' &&
    callResult.reason === 'client_ip_unknown'
  ) {
    reportClientIpUnknown('reset-check');
  }
  const fault =
    callResult.kind === 'called' && !callResult.result.ok
      ? authCallFaultOf(callResult.result.failure)
      : undefined;
  if (fault !== undefined) {
    reportAuthCallFault('reset-check', fault);
  }
  const state = openResetLinkStateFrom(
    callResult,
    resetTokenFingerprintOf(resetToken),
  );
  if (state.kind === 'ready') {
    const { name, options } = resetCookie(webPublicUrl);
    (await cookies()).set(name, resetToken, options);
  }
  return state;
}

/** The check's 204 carries no body; the client parses an empty 204 or 205 as `undefined` (M2). */
function isNoContent(body: unknown): body is undefined {
  return body === undefined;
}
