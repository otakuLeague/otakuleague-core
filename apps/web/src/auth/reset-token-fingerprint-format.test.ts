// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  RESET_TOKEN_FINGERPRINT_LENGTH,
  resetTokenFingerprintFrom,
  type ResetTokenFingerprint,
} from './reset-token-fingerprint-format';

const FINGERPRINT = 'b1b93932';

describe('resetTokenFingerprintFrom', () => {
  it.each(['b1b93932', '00000000', 'ffffffff', '0123abcd'])(
    'keeps %o as it is',
    (value) => {
      expect(resetTokenFingerprintFrom(value)).toBe(value);
    },
  );

  it.each<[string, unknown]>([
    ['7 characters', FINGERPRINT.slice(1)],
    ['9 characters', `${FINGERPRINT}0`],
    ['16 characters', 'b1b939327fc25381'],
    ['upper case', FINGERPRINT.toUpperCase()],
    ['one upper-case letter', 'B1b93932'],
    ['a non-hex letter', 'b1b9393g'],
    ['a leading space', ` ${FINGERPRINT}`],
    ['a trailing space', `${FINGERPRINT} `],
    ['a trailing newline', `${FINGERPRINT}\n`],
    ['an empty string', ''],
    ['a reset token', 'rT-9_Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs0Zx5Cj2Gh7Uk4Ae'],
    ['undefined', undefined],
    ['null', null],
    ['a number', 12345678],
    ['a File', new File([FINGERPRINT], FINGERPRINT)],
    ['an array', [FINGERPRINT]],
    ['a String object', new String(FINGERPRINT)],
  ])('refuses %s', (_, value) => {
    expect(resetTokenFingerprintFrom(value)).toBeUndefined();
  });

  it('takes its length from the one constant: 8 characters, 32 bits', () => {
    expect(RESET_TOKEN_FINGERPRINT_LENGTH).toBe(8);
  });

  it('gives the brand or nothing (checked by typecheck)', () => {
    expectTypeOf(resetTokenFingerprintFrom).returns.toEqualTypeOf<
      ResetTokenFingerprint | undefined
    >();
    expectTypeOf<ResetTokenFingerprint>().not.toEqualTypeOf<string>();
  });

  // Client code may use this file, so it must never pull `node:crypto` or anything else in.
  it('imports, re-exports and loads nothing', () => {
    const source = readFileSync(
      path.join(__dirname, 'reset-token-fingerprint-format.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/^\s*import\b/m);
    expect(source).not.toMatch(/^\s*export\b[^;]*?\bfrom\s*['"]/m);
    expect(source).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
  });
});
