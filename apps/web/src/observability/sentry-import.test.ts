import { createRequire } from 'node:module';
import path from 'node:path';
// Erased at build: a type import loads nothing, so the SDK still evaluates under the trap.
import type { BrowserOptions } from '@sentry/nextjs';
import { afterEach, expect, it, vi } from 'vitest';

// ADR 0021 Addendum 1i (Q5, I6). Its own file: the SDK must be evaluated here, under the trap.
// Same browser build as sentry-browser.test.ts (Vitest would resolve the Node one), and only
// loaded on the first import of @sentry/nextjs, so nothing may import it statically here.
vi.mock('@sentry/nextjs', () => {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve('@sentry/nextjs/package.json');
  const { exports } = require(packageJsonPath) as {
    exports: { '.': { browser: { require: string } } };
  };
  return require(
    path.join(path.dirname(packageJsonPath), exports['.'].browser.require),
  ) as Record<string, unknown>;
});

// The literal, not PASSWORD_RESET_LINK: importing shared-types here would evaluate it before the
// trap. The test checks the constant once the trap has loaded it.
const RESET_PATH = '/auth/reset';
const RESET_LINK = `${RESET_PATH}#token=trapToken-OTA140_j0-Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs`;
const INITIAL_URL = window.location.href;
const DSN = 'https://publickey@o1.ingest.de.sentry.io/42';

/** Reads of the page URL (Q5), named as the trap records them. */
const PAGE_URL_READ =
  /^location\.|^document\.(URL|documentURI|baseURI|location|referrer)$/;
/** All that the three imports touched while evaluated (the SDK's reads), measured on 11.12.0. */
const MEASURED_IMPORT_READS = [
  'document.documentElement',
  'document.createElement',
];

/**
 * A stand-in for `real` that records `${name}.${key}` for every property read, then reads it on
 * `real` (methods bound to it). The target is a blank object, so no invariant of `real`'s
 * non-configurable properties (Location's are) constrains what the trap returns.
 */
function recordingProxy(
  real: object,
  name: string,
  reads: string[],
  replaced: ReadonlyMap<PropertyKey, unknown> = new Map(),
): object {
  return new Proxy(
    {},
    {
      get(_blank, key) {
        reads.push(`${name}.${String(key)}`);
        if (replaced.has(key)) return replaced.get(key);
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function'
          ? (value.bind(real) as unknown)
          : value;
      },
      has: (_blank, key) => Reflect.has(real, key),
      getPrototypeOf: () => Reflect.getPrototypeOf(real),
    },
  );
}

/** Replaces `location` and `document` (globalThis is `window` here) with recording proxies. */
function installUrlTrap(): string[] {
  const reads: string[] = [];
  const location = recordingProxy(window.location, 'location', reads);
  vi.stubGlobal('location', location);
  vi.stubGlobal(
    'document',
    recordingProxy(
      document,
      'document',
      reads,
      new Map([['location', location]]),
    ),
  );
  return reads;
}

/** Modules of the SDK (and its @sentry dependencies) already evaluated in this process. */
function loadedSentryModules(): string[] {
  const require = createRequire(import.meta.url);
  return Object.keys(require.cache).filter((file) =>
    /[\\/]node_modules[\\/]@sentry(-internal)?[\\/]/.test(file),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', INITIAL_URL);
});

it('reads no page URL while instrumentation-client.ts imports evaluate on a reset link', async () => {
  window.history.replaceState(null, '', RESET_LINK);
  // Loaded already, the SDK would read nothing below and the test would pass for nothing.
  expect(loadedSentryModules()).toEqual([]);
  const reads = installUrlTrap();

  // In instrumentation-client.ts order: the gate, the SDK, ./sentry.
  await import('../auth/reset-link-fragment');
  const Sentry = await import('@sentry/nextjs');
  const { BROWSER_SENTRY_OPTIONS } = await import('./sentry');
  const importReads = reads.splice(0);

  expect(importReads.filter((read) => PAGE_URL_READ.test(read))).toEqual([]);
  // Any other read is a review; none at all means the imports ran before the trap.
  expect(new Set(importReads)).toEqual(new Set(MEASURED_IMPORT_READS));
  // The registry checked first is the one the SDK lands in.
  expect(loadedSentryModules()).not.toEqual([]);
  const { PASSWORD_RESET_LINK } = await import('@otakuleague/shared-types');
  expect(PASSWORD_RESET_LINK).toMatchObject({
    path: RESET_PATH,
    tokenParam: 'token',
  });

  // Control: the SDK's own URL read at init and capture goes through the trap. No network: the
  // transport only keeps the item types it was handed.
  const sentItemTypes: string[] = [];
  const transport: NonNullable<BrowserOptions['transport']> = () => ({
    send: (envelope) => {
      sentItemTypes.push(...envelope[1].map(([header]) => header.type));
      return Promise.resolve({});
    },
    flush: () => Promise.resolve(true),
  });
  Sentry.init({ ...BROWSER_SENTRY_OPTIONS, dsn: DSN, transport });
  Sentry.captureException(new Error('import trap control'));
  await Sentry.close(2000);

  expect(sentItemTypes).toContain('event');
  expect(reads).toContain('location.href');
});
