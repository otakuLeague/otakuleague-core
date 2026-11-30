// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  resetTokenFingerprintFrom,
  resetTokenFingerprintOf,
  type ResetTokenFingerprint,
} from './reset-token-fingerprint';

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

  it('is never a prefix of the hash the API stores (ADR 0021 Addendum 1k, L6)', () => {
    for (const token of [TOKEN, NEIGHBOUR]) {
      const stored = storedHashHex(token);
      expect(stored.startsWith(resetTokenFingerprintOf(token))).toBe(false);
    }
    expect(storedHashHex(TOKEN).slice(0, 8)).toBe('4df47762');
  });

  it('is 8 lower-case hex characters, never a piece of the token', () => {
    for (const token of [TOKEN, NEIGHBOUR, 'A'.repeat(43), '_'.repeat(43)]) {
      const fingerprint = resetTokenFingerprintOf(token);
      expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);
      expect(token).not.toContain(fingerprint);
      expect(resetTokenFingerprintFrom(fingerprint)).toBe(fingerprint);
    }
  });

  it('gives the brand, and the parser the brand or nothing (checked by typecheck)', () => {
    expectTypeOf(
      resetTokenFingerprintOf,
    ).returns.toEqualTypeOf<ResetTokenFingerprint>();
    expectTypeOf(resetTokenFingerprintFrom).returns.toEqualTypeOf<
      ResetTokenFingerprint | undefined
    >();
    expectTypeOf<ResetTokenFingerprint>().not.toEqualTypeOf<string>();
  });
});

describe('resetTokenFingerprintFrom', () => {
  it.each(['b1b93932', '00000000', 'ffffffff', '0123abcd'])(
    'keeps %o as it is',
    (value) => {
      expect(resetTokenFingerprintFrom(value)).toBe(value);
    },
  );

  it.each<[string, unknown]>([
    ['7 characters', VECTOR.slice(1)],
    ['9 characters', `${VECTOR}0`],
    ['16 characters', 'b1b939327fc25381'],
    ['upper case', VECTOR.toUpperCase()],
    ['one upper-case letter', 'B1b93932'],
    ['a non-hex letter', 'b1b9393g'],
    ['a leading space', ` ${VECTOR}`],
    ['a trailing space', `${VECTOR} `],
    ['a trailing newline', `${VECTOR}\n`],
    ['an empty string', ''],
    ['the token itself', TOKEN],
    ['undefined', undefined],
    ['null', null],
    ['a number', 12345678],
    ['a File', new File([VECTOR], VECTOR)],
    ['an array', [VECTOR]],
    ['a String object', new String(VECTOR)],
  ])('refuses %s', (_, value) => {
    expect(resetTokenFingerprintFrom(value)).toBeUndefined();
  });
});
