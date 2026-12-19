// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The server-only gate (ADR 0003 OTA-184 addendum): a source scan, so it also sees `import()`, a
// re-export and an alias that lint might miss. A new importer of apiClient() changes this table in
// review; route handlers call a loader instead (ADR 0017 Addendum "slice 2 plan").
const WEB_DIR = path.resolve(__dirname, '../..');
const SKIPPED_DIRS = new Set(['node_modules', '.next']);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const SERVER_CLIENT = 'src/api/server-client.ts';
// `from '…server-client'`, `import '…'` or `import('…')`, with or without an extension.
const SERVER_CLIENT_SPECIFIER =
  /(\bfrom|\bimport)\s*\(?\s*['"`][^'"`\n]*server-client(\.[cm]?[jt]sx?)?['"`]/;
const USE_CLIENT = /['"]use client['"]/;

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
const textOf = (file: string) =>
  SOURCES.find((source) => source.file === file)?.text ?? '';

const IMPORTERS = [
  'proxy.ts',
  'src/anime/data.ts',
  'src/auth/credential-call.ts',
  'src/auth/session-call.ts',
];

describe('src/api/server-client.ts', () => {
  it("starts with import 'server-only', so a client bundle that reaches it fails the build", () => {
    expect(textOf(SERVER_CLIENT)).toMatch(/^import 'server-only';\n/);
  });

  it('is imported only by the pinned server files (tests aside)', () => {
    expect(
      SOURCES.filter(
        // The lint config names the module in its gates and comments; it imports nothing.
        ({ file, text }) =>
          file !== 'eslint.config.mjs' && SERVER_CLIENT_SPECIFIER.test(text),
      )
        .map(({ file }) => file)
        .sort(),
    ).toEqual(IMPORTERS);
  });

  it.each([SERVER_CLIENT, ...IMPORTERS])(
    'has no use client directive in %s',
    (file) => {
      expect(textOf(file)).not.toBe('');
      expect(textOf(file)).not.toMatch(USE_CLIENT);
    },
  );
});
