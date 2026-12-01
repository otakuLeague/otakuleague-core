// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The auth cookie import gate (ADR 0015 Addendum 1f-vi decision 7, N39): a source scan, not lint,
// so it also sees an alias, a namespace import, `import()` and a comment. A new writer or reader
// of these cookies changes this table in review. Same walk as the referrer guard.
const WEB_DIR = path.resolve(__dirname, '../..');
const SKIPPED_DIRS = new Set(['node_modules', '.next']);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(WEB_DIR, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const file = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        return SKIPPED_DIRS.has(entry.name) ? [] : filesUnder(file);
      }
      return entry.isFile() ? [file] : [];
    },
  );
}

const SOURCES = filesUnder('')
  .filter((file) => SOURCE_FILE.test(file) && !TEST_FILE.test(file))
  .map((file) => ({
    file,
    text: readFileSync(path.join(WEB_DIR, file), 'utf8'),
  }));

const DEFINITION = 'src/auth/auth-cookies.ts';
const SIGN_UP_ACTION = 'src/auth/sign-up-action.ts';
const VERIFY_EMAIL_LINK = 'src/auth/verify-email-link.ts';
const FLASH_EMAIL = 'src/auth/flash-email.ts';
const CHECK_EMAIL_LEDE = 'app/auth/check-email/check-email-lede.tsx';
const RESEND_ACTION = 'src/auth/resend-verification-action.ts';
const CONFIRM_EMAIL_ACTION = 'src/auth/confirm-email-action.ts';
const OPEN_RESET_LINK_ACTION = 'src/auth/open-password-reset-link-action.ts';
const RESET_LINK_FRAGMENT = 'src/auth/reset-link-fragment.ts';
const USE_RESET_LINK = 'src/auth/use-reset-link.ts';
const RESET_LINK = 'app/auth/reset/reset-link.tsx';
const RESET_PAGE = 'app/auth/reset/page.tsx';
const RESET_TOKEN_FINGERPRINT = 'src/auth/reset-token-fingerprint.ts';
const RESET_TOKEN_FINGERPRINT_FORMAT =
  'src/auth/reset-token-fingerprint-format.ts';
const CONFIRM_RESET_FORM_STATE =
  'src/auth/confirm-password-reset-form-state.ts';

const PINNED: Readonly<Record<string, readonly string[]>> = {
  signUpCookie: [DEFINITION, SIGN_UP_ACTION, VERIFY_EMAIL_LINK],
  clearedSignUpCookie: [DEFINITION, VERIFY_EMAIL_LINK],
  verifyCookie: [DEFINITION, CONFIRM_EMAIL_ACTION, VERIFY_EMAIL_LINK],
  clearedVerifyCookie: [DEFINITION, CONFIRM_EMAIL_ACTION],
  flashCookie: [DEFINITION, FLASH_EMAIL, SIGN_UP_ACTION],
  // A crafted link plants its own token here (ADR 0021 Addendum 1i, W1): 1k's fingerprint is the gate.
  resetCookie: [DEFINITION, OPEN_RESET_LINK_ACTION],
  // Confirm's clear for `changed` and its own `dead` only (Addendum 1k, L5); 1k-c adds the action.
  clearedResetCookie: [DEFINITION],
};

// The flash's reader is not an auth cookie helper (N42): it stays out of the 6-file count above.
// The reset link's token has one road into the cookie (ADR 0021 Addendum 1i, Q4): the gate's
// fragment, taken by one hook only, which alone calls the open action. The hook has one mount, and
// that component one renderer, the page (Addendum 1j, R1): a second one would take the fragment first.
// The fingerprint (Addendum 1k, L1) is made from a token only on the server, where the token is:
// a form recomputing it from the reset cookie would rebind to another tab's link. Its maker needs
// `node:crypto` (Next would bundle a polyfill into client code, not fail the build); the brand and
// the parser live in a file that imports nothing, and only confirm's form reader parses one.
const PINNED_READERS: Readonly<Record<string, readonly string[]>> = {
  readFlashEmail: [FLASH_EMAIL, CHECK_EMAIL_LEDE, RESEND_ACTION],
  takeResetLinkFragment: [RESET_LINK_FRAGMENT, USE_RESET_LINK],
  openPasswordResetLinkAction: [OPEN_RESET_LINK_ACTION, USE_RESET_LINK],
  useResetLink: [USE_RESET_LINK, RESET_LINK],
  ResetLink: [RESET_PAGE, RESET_LINK],
  resetTokenFingerprintOf: [RESET_TOKEN_FINGERPRINT, OPEN_RESET_LINK_ACTION],
  resetTokenFingerprintFrom: [
    RESET_TOKEN_FINGERPRINT_FORMAT,
    CONFIRM_RESET_FORM_STATE,
  ],
};

const filesNaming = (helper: string) =>
  SOURCES.filter(({ text }) => new RegExp(`\\b${helper}\\b`).test(text))
    .map(({ file }) => file)
    .sort();

// The cookie names themselves: a hand-built `cookies().get('__Host-ol_verify')` or a second
// `authCookie('ol_signup', …)` skips the helpers. Comments count; prose says "the binding".
const PRIVACY = 'src/legal/privacy.tsx';
const EMAIL_LINK = 'src/auth/email-link.ts';
const PINNED_NAMES: Readonly<Record<string, readonly string[]>> = {
  ol_signup: [
    DEFINITION,
    EMAIL_LINK,
    PRIVACY,
    SIGN_UP_ACTION,
    VERIFY_EMAIL_LINK,
  ],
  ol_verify: [DEFINITION, PRIVACY, VERIFY_EMAIL_LINK],
  ol_flash: [DEFINITION, FLASH_EMAIL, PRIVACY, SIGN_UP_ACTION],
  ol_reset: [DEFINITION, PRIVACY],
};

const filesHolding = (literal: string) =>
  SOURCES.filter(({ text }) => text.includes(literal))
    .map(({ file }) => file)
    .sort();

describe('auth cookie import gate', () => {
  it('scans the sources of apps/web, never a test or build output', () => {
    const files = SOURCES.map(({ file }) => file);

    expect(files).toEqual(
      expect.arrayContaining([DEFINITION, SIGN_UP_ACTION, 'proxy.ts']),
    );
    expect(files.filter((file) => TEST_FILE.test(file))).toEqual([]);
    expect(
      files.filter((file) =>
        file.split('/').some((part) => SKIPPED_DIRS.has(part)),
      ),
    ).toEqual([]);
  });

  it.each(Object.entries(PINNED))(
    'finds %s only in its pinned files',
    (helper, files) => {
      expect(filesNaming(helper)).toEqual([...files].sort());
    },
  );

  it.each(Object.entries(PINNED_READERS))(
    'finds %s only in its pinned files',
    (helper, files) => {
      expect(filesNaming(helper)).toEqual([...files].sort());
    },
  );

  // Only the maker and the parser turn a string into the brand: a cast anywhere else skips both.
  it('finds a cast to ResetTokenFingerprint only in its two definition files', () => {
    expect(
      SOURCES.filter(({ text }) => /\bas\s+ResetTokenFingerprint\b/.test(text))
        .map(({ file }) => file)
        .sort(),
    ).toEqual([RESET_TOKEN_FINGERPRINT, RESET_TOKEN_FINGERPRINT_FORMAT].sort());
  });

  // It names every auth cookie and is the proxy's Location origin: only the parser makes one, so a
  // request's Host can never be cast into it (OTA-226).
  it('finds a cast to WebPublicUrl only in its definition file', () => {
    expect(
      SOURCES.filter(({ text }) => /\bas\s+WebPublicUrl\b/.test(text)).map(
        ({ file }) => file,
      ),
    ).toEqual(['src/auth/web-public-url.ts']);
  });

  it('pins 6 files in all, the definition included', () => {
    expect(new Set(Object.values(PINNED).flat()).size).toBe(6);
  });

  it.each(Object.entries(PINNED_NAMES))(
    'finds the cookie name %s only in its pinned files',
    (literal, files) => {
      expect(filesHolding(literal)).toEqual([...files].sort());
    },
  );
});
