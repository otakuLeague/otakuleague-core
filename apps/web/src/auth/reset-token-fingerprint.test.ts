// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { resetTokenFingerprintOf } from './reset-token-fingerprint';
import {
  resetTokenFingerprintFrom,
  type ResetTokenFingerprint,
} from './reset-token-fingerprint-format';

const TOKEN = 'rT-9_Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs0Zx5Cj2Gh7Uk4Ae';
const NEIGHBOUR = `${TOKEN.slice(0, -1)}f`;
// Recomputed with Node: SHA-256 over "otakuleague:reset-form-fingerprint:v1:" then the token, UTF-8.
const VECTOR = 'b1b93932';
const NEIGHBOUR_VECTOR = '56d99925';
/** What the API stores in `auth_token.token_hash`: the SHA-256 of the bare token. */
const storedHashHex = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');

describe('resetTokenFingerprintOf', () => {
  it('is the pinned vector, and one changed character gives another', () => {
    expect(resetTokenFingerprintOf(TOKEN)).toBe(VECTOR);
    expect(resetTokenFingerprintOf(NEIGHBOUR)).toBe(NEIGHBOUR_VECTOR);
  });

  it('is not derived from the hash the API stores (ADR 0021 Addendum 1k, L6)', () => {
    for (const token of [TOKEN, NEIGHBOUR]) {
      const stored = storedHashHex(token);
      expect(stored.startsWith(resetTokenFingerprintOf(token))).toBe(false);
    }
    expect(storedHashHex(TOKEN).slice(0, 8)).toBe('4df47762');
  });

  it('is 8 lower-case hex characters the parser keeps, never a piece of the token', () => {
    for (const token of [TOKEN, NEIGHBOUR, 'A'.repeat(43), '_'.repeat(43)]) {
      const fingerprint = resetTokenFingerprintOf(token);
      expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);
      expect(token).not.toContain(fingerprint);
      expect(resetTokenFingerprintFrom(fingerprint)).toBe(fingerprint);
    }
  });

  it('gives the brand (checked by typecheck)', () => {
    expectTypeOf(
      resetTokenFingerprintOf,
    ).returns.toEqualTypeOf<ResetTokenFingerprint>();
  });
});
