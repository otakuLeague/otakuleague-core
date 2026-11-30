declare const resetTokenFingerprintBrand: unique symbol;

/**
 * Names one reset token without holding it (ADR 0021 Addendum 1k, L1 and L6): the open answers it
 * on `ready`, the reset form sends it back, and confirm (1k-c) spends the token in the reset cookie
 * only when that token's fingerprint is this one, so a password typed into one tab's form never
 * goes to a link opened in another tab. Not a secret: compared with `===`, and it may sit in a
 * form field or a URL. This file depends on nothing, so client code may use it; only
 * `reset-token-fingerprint.ts` (server only) makes one from a token.
 */
export type ResetTokenFingerprint = string & {
  readonly [resetTokenFingerprintBrand]: true;
};

/** Lower-case hex characters in a fingerprint: 32 bits. */
export const RESET_TOKEN_FINGERPRINT_LENGTH = 8;

const FINGERPRINT_PATTERN = new RegExp(
  `^[0-9a-f]{${String(RESET_TOKEN_FINGERPRINT_LENGTH)}}$`,
);

/** A fingerprint sent back by a form or a URL: exactly 8 lower-case hex characters, else nothing. */
export function resetTokenFingerprintFrom(
  value: unknown,
): ResetTokenFingerprint | undefined {
  return typeof value === 'string' && FINGERPRINT_PATTERN.test(value)
    ? (value as ResetTokenFingerprint)
    : undefined;
}
