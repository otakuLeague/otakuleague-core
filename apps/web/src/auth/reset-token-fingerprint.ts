import { createHash } from 'node:crypto';
import {
  RESET_TOKEN_FINGERPRINT_LENGTH,
  type ResetTokenFingerprint,
} from './reset-token-fingerprint-format';

/**
 * Hashed in front of the token, so the fingerprint is not derived from the API's stored
 * `auth_token.token_hash` (the SHA-256 of the bare token; ADR 0021 Addendum 1k, L6). Changing it
 * changes every fingerprint.
 */
const FINGERPRINT_LABEL = 'otakuleague:reset-form-fingerprint:v1:';

/**
 * The fingerprint of a reset token (Addendum 1k, L1): the first 8 lower-case hex characters of
 * SHA-256 over the label then the token, as UTF-8. Server only (`node:crypto`): the cookie gate
 * pins its callers, since Next would bundle a crypto polyfill into client code rather than fail.
 */
export function resetTokenFingerprintOf(token: string): ResetTokenFingerprint {
  return createHash('sha256')
    .update(`${FINGERPRINT_LABEL}${token}`, 'utf8')
    .digest('hex')
    .slice(0, RESET_TOKEN_FINGERPRINT_LENGTH) as ResetTokenFingerprint;
}
