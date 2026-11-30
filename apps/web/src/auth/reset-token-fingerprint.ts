import { createHash } from 'node:crypto';

declare const resetTokenFingerprintBrand: unique symbol;

/**
 * Names one reset token without holding it (ADR 0021 Addendum 1k, L1 and L6): the open answers it
 * on `ready`, the reset form sends it back, and confirm (1k-c) spends the token in the reset cookie
 * only when that token's fingerprint is this one, so a password typed into one tab's form never
 * goes to a link opened in another tab. Not a secret: compared with `===`, and it may sit in
 * a form field or a URL. Server only (`node:crypto`): client code imports the type alone, and
 * `auth-cookie-importers.test.ts` pins every value importer (Next would bundle a polyfill, not fail).
 */
export type ResetTokenFingerprint = string & {
  readonly [resetTokenFingerprintBrand]: true;
};

/**
 * Hashed in front of the token, so the fingerprint is never a prefix of the API's stored
 * `auth_token.token_hash` (the SHA-256 of the bare token). Changing it changes every fingerprint.
 */
const FINGERPRINT_LABEL = 'otakuleague:reset-form-fingerprint:v1:';
const FINGERPRINT_LENGTH = 8;
const FINGERPRINT_PATTERN = /^[0-9a-f]{8}$/;

/** The first 8 lower-case hex characters of SHA-256 over the label then the token, as UTF-8. */
export function resetTokenFingerprintOf(token: string): ResetTokenFingerprint {
  return createHash('sha256')
    .update(`${FINGERPRINT_LABEL}${token}`, 'utf8')
    .digest('hex')
    .slice(0, FINGERPRINT_LENGTH) as ResetTokenFingerprint;
}

/** A fingerprint sent back by a form or a URL: exactly 8 lower-case hex characters, else nothing. */
export function resetTokenFingerprintFrom(
  value: unknown,
): ResetTokenFingerprint | undefined {
  return typeof value === 'string' && FINGERPRINT_PATTERN.test(value)
    ? (value as ResetTokenFingerprint)
    : undefined;
}
