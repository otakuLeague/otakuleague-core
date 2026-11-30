import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import * as Sentry from '@sentry/nextjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_SENTRY_OPTIONS, SENTRY_TUNNEL_PATH } from './sentry';

// Vitest resolves @sentry/nextjs to its Node build; the browser bundle gets the "browser" export.
// Load that same file here, for this test and for ./sentry.
// The CommonJS entry of the package's own "browser" export: Node cannot load the ESM one
// (extensionless `next/router` import). Read from the exports map so an SDK upgrade follows it.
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

const SECRETS = {
  email: 'ota87.visitor@example.com',
  password: 'hunter2-ota87',
  bearer: 'eyJota87BearerSecretValue',
  console: 'console-secret-ota87',
  userId: 'user-id-ota87',
};

const DSN = 'https://publickey@o1.ingest.de.sentry.io/42';
const INITIAL_URL = window.location.href;

interface SentEnvelope {
  readonly url: string;
  readonly body: string;
}

// The SDK keeps the first fetch it finds for the whole file (getNativeImplementation), so every
// test stubs this one recorder and reads this one list, emptied after each test.
const sent: SentEnvelope[] = [];

/** The envelope as text; any other body kind throws, so a leak check never reads an empty string. */
function envelopeText(body: RequestInit['body']): string {
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return new TextDecoder().decode(body);
  }
  throw new Error(`unreadable envelope body (${typeof body})`);
}

function recordEnvelope(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  sent.push({
    url: input instanceof Request ? input.url : input.toString(),
    body: envelopeText(init?.body),
  });
  return Promise.resolve(new Response(null, { status: 200 }));
}

/** Stubs the transport's fetch and returns what it sent, in order. */
function recordEnvelopes(): readonly SentEnvelope[] {
  vi.stubGlobal('fetch', recordEnvelope);
  return sent;
}

function eventEnvelopes(envelopes: readonly SentEnvelope[]): SentEnvelope[] {
  return envelopes.filter((request) =>
    request.body.includes('"type":"event"'),
  );
}

afterEach(async () => {
  await Sentry.close(0);
  vi.unstubAllGlobals();
  sent.length = 0;
  window.history.replaceState(null, '', INITIAL_URL);
});

describe('browser Sentry options', () => {
  it('send envelopes to the tunnel, already scrubbed (OTA-79 scrubbing runs in the browser)', async () => {
    const sent = recordEnvelopes();
    Sentry.init({ ...BROWSER_SENTRY_OPTIONS, dsn: DSN });

    Sentry.setUser({ id: SECRETS.userId, email: SECRETS.email });
    console.log(`debug ${SECRETS.console}`);
    Sentry.captureException(
      new Error(
        `login failed for ${SECRETS.email} with password=${SECRETS.password} Bearer ${SECRETS.bearer}`,
      ),
    );
    await Sentry.flush(2000);

    const events = eventEnvelopes(sent);
    expect(events).toHaveLength(1);
    expect(events[0]?.url).toBe(SENTRY_TUNNEL_PATH);
    // The tunnel finds the project in the envelope header.
    expect(JSON.parse(events[0]?.body.split('\n')[0] ?? '{}')).toMatchObject({
      dsn: DSN,
    });
    expect(events[0]?.body).toContain('[redacted]');
    for (const secret of Object.values(SECRETS)) {
      expect(sent.map((request) => request.body).join('\n')).not.toContain(
        secret,
      );
    }
  });

  // ADR 0021 Decision 6: the SDK's urlQueryParams filter keeps a fragment, so only our scrubbers cut it.
  it('never sends the reset token from the page URL or a navigation breadcrumb', async () => {
    const token = 'fake-reset_token-Zx9Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs';
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { path, tokenParam } = PASSWORD_RESET_LINK;
    const sent = recordEnvelopes();
    const rawEvents: string[] = [];
    const rawBreadcrumbs: string[] = [];
    Sentry.init({
      ...BROWSER_SENTRY_OPTIONS,
      dsn: DSN,
      beforeSend: (event) => {
        rawEvents.push(JSON.stringify(event));
        return BROWSER_SENTRY_OPTIONS.beforeSend(event);
      },
      beforeBreadcrumb: (breadcrumb) => {
        rawBreadcrumbs.push(JSON.stringify(breadcrumb));
        return BROWSER_SENTRY_OPTIONS.beforeBreadcrumb(breadcrumb);
      },
    });

    window.history.pushState(null, '', `${path}#${tokenParam}=${token}`);
    Sentry.captureException(new Error('reset page failed with the link'));
    // What the web page must do first: strip the fragment from the address bar.
    window.history.replaceState(null, '', path);
    Sentry.captureException(new Error('reset page failed after the strip'));
    await Sentry.flush(2000);

    expect(rawEvents.join('\n')).toContain(token);
    expect(rawBreadcrumbs.join('\n')).toContain(token);
    expect(sent.map((request) => request.body).join('\n')).not.toContain(
      token,
    );
    const events = eventEnvelopes(sent).map(
      (request) =>
        JSON.parse(request.body.split('\n')[2] ?? '{}') as {
          readonly request?: { readonly url?: string };
          readonly breadcrumbs?: readonly {
            readonly category?: string;
            readonly data?: Record<string, unknown>;
          }[];
        },
    );
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.request?.url).toMatch(new RegExp(`${path}$`));
    }
    expect(events[1]?.breadcrumbs).toContainEqual({
      category: 'navigation',
      data: { from: path, to: path },
      timestamp: expect.any(Number) as unknown,
    });
  });

  // ADR 0021 Decision 6: beforeSend never runs on a transaction, whose url.full keeps the fragment.
  // An exact allowlist, so a sample rate or an `integrations` entry (tracing, Replay) is a review.
  it('keeps tracing and Replay off, so no transaction carries the reset token', () => {
    expect(Object.keys(BROWSER_SENTRY_OPTIONS).sort()).toEqual([
      'beforeBreadcrumb',
      'beforeSend',
      'dataCollection',
      'denyUrls',
      'dsn',
      'environment',
      'ignoreErrors',
      'release',
      'tunnel',
    ]);
    // Read as text: the one browser init passes these options and nothing else.
    const instrumentation = readFileSync(
      path.resolve(__dirname, '../../instrumentation-client.ts'),
      'utf8',
    );
    expect(instrumentation.match(/Sentry\.init\(/g)).toEqual(['Sentry.init(']);
    expect(instrumentation).toContain('Sentry.init(BROWSER_SENTRY_OPTIONS);');
  });
});
