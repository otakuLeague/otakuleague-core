import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
// Erased at build: a type import loads nothing, so the SDK still evaluates under the trap.
import type { BrowserOptions } from '@sentry/nextjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// ADR 0021 Addendum 1i (Q5, I6). The three imports of instrumentation-client.ts (the list pinned in
// sentry-browser.test.ts) must evaluate here, under the trap: this file needs Vitest's default
// per-file isolation (never `isolate: false`), and its value imports stay `node:*` and `vitest`
// (pinned below). Same browser build as sentry-browser.test.ts: Vitest would resolve the Node one.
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
const RESET_TOKEN = 'trapToken-OTA140_j0-Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs';
const INITIAL_URL = window.location.href;
const DSN = 'https://publickey@o1.ingest.de.sentry.io/42';

/** Reads of the page URL (Q5) at any depth, named as the trap records them. Never loosened. */
const PAGE_URL_READ =
  /\blocation\b|\.(URL|documentURI|baseURI|referrer|href)\b|^(navigation|frames)$/;

/**
 * Every access the three imports make, measured with SDK 11.12.0: all of it from the Next 16.4.6
 * modules the SDK pulls in, `next/dist/shared/lib/deployment-id.js` (the `data-dpl-id` attribute)
 * and `next/dist/client/route-loader.js` (prefetch support). A change after an SDK or Next upgrade
 * is a security review of the new access, never a quick edit of this list.
 */
const MEASURED_IMPORT_READS: ReadonlySet<string> = new Set([
  'document.documentElement',
  'document.documentElement.dataset',
  'document.documentElement.dataset.dplId',
  'document.documentElement.removeAttribute',
  'document.documentElement.removeAttribute("data-dpl-id")',
  'document.createElement',
  'document.createElement("link")',
  'document.createElement("link").relList',
  'document.createElement("link").relList.supports',
  'document.createElement("link").relList.supports("prefetch")',
]);

/** A measured access hands back a trapped object, so what is done with it is recorded too. */
function trapIfMeasured(
  value: unknown,
  access: string,
  reads: string[],
): unknown {
  return MEASURED_IMPORT_READS.has(access) &&
    typeof value === 'object' &&
    value !== null
    ? recordingProxy(value, access, reads)
    : value;
}

/** `a.b("x", object)`: string arguments as JSON, the others by type only. */
function callName(access: string, args: readonly unknown[]): string {
  const shown = args.map((arg) =>
    typeof arg === 'string' ? JSON.stringify(arg) : typeof arg,
  );
  return `${access}(${shown.join(', ')})`;
}

/**
 * A stand-in for `real` that records each access (`a.b` read, `a.b("x")` call, `a.b=` write,
 * `in a.b`, `a.*` key list) and forwards it to `real`. The target is a blank object, so the
 * non-configurable properties of Location constrain nothing the trap returns.
 */
function recordingProxy(real: object, name: string, reads: string[]): object {
  return new Proxy(
    {},
    {
      get(_blank, key) {
        const access = `${name}.${String(key)}`;
        reads.push(access);
        const value: unknown = Reflect.get(real, key, real);
        if (typeof value !== 'function') {
          return trapIfMeasured(value, access, reads);
        }
        return (...args: unknown[]) => {
          const call = callName(access, args);
          reads.push(call);
          return trapIfMeasured(Reflect.apply(value, real, args), call, reads);
        };
      },
      set(_blank, key, value) {
        reads.push(`${name}.${String(key)}=`);
        return Reflect.set(real, key, value, real);
      },
      has(_blank, key) {
        reads.push(`in ${name}.${String(key)}`);
        return Reflect.has(real, key);
      },
      ownKeys() {
        reads.push(`${name}.*`);
        return Reflect.ownKeys(real);
      },
    },
  );
}

/**
 * Replaces `location` and `document` (globalThis is `window` here) with recording proxies, and
 * records any read of `navigation` and `frames` (two other roads to the URL). Undone by
 * `vi.unstubAllGlobals()`, which restores what `vi.stubGlobal` saw first.
 */
function installUrlTrap(): string[] {
  const reads: string[] = [];
  vi.stubGlobal('location', recordingProxy(window.location, 'location', reads));
  vi.stubGlobal('document', recordingProxy(document, 'document', reads));
  for (const name of ['navigation', 'frames']) {
    const value: unknown = Reflect.get(globalThis, name);
    vi.stubGlobal(name, value);
    Object.defineProperty(globalThis, name, {
      get: () => {
        reads.push(name);
        return value;
      },
      configurable: true,
    });
  }
  return reads;
}

/** Modules of the SDK (and its @sentry dependencies) already evaluated in this process. */
function loadedSentryModules(): string[] {
  const require = createRequire(import.meta.url);
  return Object.keys(require.cache).filter((file) =>
    /[\\/]node_modules[\\/]@sentry(-internal)?[\\/]/.test(file),
  );
}

// Counted as well as thrown: the SDK may swallow the throw.
let networkAttempts = 0;

function noNetwork(): never {
  networkAttempts += 1;
  throw new Error('no network in the import trap');
}

/** Throws when built; `open` and `send` exist because the SDK wraps them at init. */
class NoNetworkRequest {
  constructor() {
    noNetwork();
  }
  open(): never {
    return noNetwork();
  }
  send(): never {
    return noNetwork();
  }
}

beforeEach(() => {
  // Nothing in this file may reach the network, the SDK included.
  networkAttempts = 0;
  vi.stubGlobal('fetch', noNetwork);
  vi.stubGlobal('XMLHttpRequest', NoNetworkRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', INITIAL_URL);
});

it('reads no page URL while instrumentation-client.ts imports evaluate on a reset link', async () => {
  window.history.replaceState(null, '', `${RESET_PATH}#token=${RESET_TOKEN}`);
  expect(window.location.hash).toBe(`#token=${RESET_TOKEN}`);
  // Loaded already, the SDK would read nothing below and the test would pass for nothing.
  expect(loadedSentryModules()).toEqual([]);
  const reads = installUrlTrap();

  // In instrumentation-client.ts order: the gate, the SDK, ./sentry. Reset first, so a first-party
  // module evaluated earlier (a top-level `await import`) evaluates again here, under the trap.
  vi.resetModules();
  const { captureResetLinkFragment } =
    await import('../auth/reset-link-fragment');
  const Sentry = await import('@sentry/nextjs');
  const { BROWSER_SENTRY_OPTIONS } = await import('./sentry');
  const importReads = reads.splice(0);

  expect(importReads.filter((read) => PAGE_URL_READ.test(read))).toEqual([]);
  // Any other access is a review; none at all means the imports ran before the trap.
  expect(new Set(importReads)).toEqual(MEASURED_IMPORT_READS);
  // The registry checked first is the one the SDK lands in.
  expect(loadedSentryModules()).not.toEqual([]);
  const { PASSWORD_RESET_LINK } = await import('@otakuleague/shared-types');
  expect(PASSWORD_RESET_LINK).toMatchObject({
    path: RESET_PATH,
    tokenParam: 'token',
  });

  // Then as instrumentation-client.ts goes on: the gate, init, and one error. Neither what the SDK
  // builds nor what it sends holds the token. The transport keeps envelopes; it sends nothing.
  captureResetLinkFragment(window);
  reads.splice(0);
  const raw: string[] = [];
  const envelopes: string[] = [];
  const transport: NonNullable<BrowserOptions['transport']> = () => ({
    send: (envelope) => {
      envelopes.push(JSON.stringify(envelope));
      return Promise.resolve({});
    },
    flush: () => Promise.resolve(true),
  });
  Sentry.init({
    ...BROWSER_SENTRY_OPTIONS,
    dsn: DSN,
    transport,
    beforeSend: (event) => {
      raw.push(JSON.stringify(event));
      return BROWSER_SENTRY_OPTIONS.beforeSend(event);
    },
    beforeBreadcrumb: (breadcrumb) => {
      raw.push(JSON.stringify(breadcrumb));
      return BROWSER_SENTRY_OPTIONS.beforeBreadcrumb(breadcrumb);
    },
  });
  window.history.pushState(null, '', `${RESET_PATH}/password`);
  Sentry.captureException(new Error('import trap control'));
  await Sentry.close(2000);

  expect(envelopes.join('\n')).toContain('"type":"event"');
  expect([...raw, ...envelopes].join('\n')).not.toContain(RESET_TOKEN);
  // Controls: the SDK's own URL read goes through the trap, and the checked text holds a
  // URL-bearing breadcrumb.
  expect(reads).toContain('location.href');
  expect(raw.join('\n')).toContain('"category":"navigation"');
  expect(raw.join('\n')).toContain(
    `"from":"${RESET_PATH}","to":"${RESET_PATH}/password"`,
  );
  expect(networkAttempts).toBe(0);
});

it('imports nothing at the top that the trap would then miss (node:* and vitest only)', () => {
  const source = readFileSync(__filename, 'utf8');
  const valueImports = [
    ...source.matchAll(
      /^(?:import|export)(?!\s+type\b)[^;]*?['"]([^'"]+)['"]/gm,
    ),
  ].map((match) => match[1] ?? '');

  expect(valueImports).toContain('vitest');
  expect(
    valueImports.filter(
      (specifier) => specifier !== 'vitest' && !specifier.startsWith('node:'),
    ),
  ).toEqual([]);
});
