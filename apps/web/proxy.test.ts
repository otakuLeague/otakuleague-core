// @vitest-environment node
import { EMAIL_VERIFICATION_LINK } from '@otakuleague/shared-types';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from './proxy';
import { EMAIL_LINK_LANDINGS } from './src/auth/email-link';

vi.mock('./src/auth/auth-reports', () => ({ reportClientIpUnknown: vi.fn() }));

const VISITOR_POST = {
  'next-action': 'f00dfeed',
  'x-forwarded-for': '203.0.113.7',
  host: 'otakuleague.com',
  origin: 'https://otakuleague.com',
  'sec-fetch-site': 'same-origin',
};

const TOKEN = 'Vk3'.padEnd(43, 'q');
const LINK = `${EMAIL_VERIFICATION_LINK.path}?${EMAIL_VERIFICATION_LINK.tokenParam}=${TOKEN}`;
const VISITOR_CLICK = {
  'x-forwarded-for': '203.0.113.7',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
  'sec-fetch-site': 'none',
};

/** A fresh module, so this instance's counters and secret start anew. */
async function freshProxy(webPublicUrl = 'https://otakuleague.com') {
  vi.resetModules();
  vi.stubEnv('VERCEL', '1');
  vi.stubEnv('WEB_PUBLIC_URL', webPublicUrl);
  const { proxy } = await import('./proxy');
  return {
    postTo: (path: string, headers = VISITOR_POST) =>
      proxy(
        new NextRequest(`https://otakuleague.com${path}`, {
          method: 'POST',
          headers,
        }),
      ),
    openLink: (link: string = LINK, headers = VISITOR_CLICK) =>
      proxy(new NextRequest(`https://otakuleague.com${link}`, { headers })),
  };
}

/**
 * Whether Next invokes the proxy: like its server (`resolve-routes.js`, Next 16.4.6), the matcher
 * is tried on the raw path and on the percent-decoded one; the testing helper tries the raw only.
 */
function proxyInvoked(url: string, headers: Record<string, string>) {
  const decoded = (() => {
    try {
      return decodeURIComponent(url);
    } catch {
      return url;
    }
  })();
  return [url, decoded].some((path) =>
    unstable_doesMiddlewareMatch({ config, url: path, headers }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('proxy matcher (N26)', () => {
  it.each<[string, string, Record<string, string>, boolean]>([
    ['an anime page', '/anime/naruto/cast', {}, true],
    ['an action fetch on the home page', '/', { 'next-action': 'a1' }, true],
    [
      'a no-JS form on any page',
      '/auth',
      { 'content-type': 'multipart/form-data; boundary=x' },
      true,
    ],
    ['a plain GET elsewhere', '/season', {}, false],
    // Benign gap: with no content-type an empty id is not form data, and Next finds no action
    // for it (`getActionModIdOrError` throws "Missing 'next-action' header"), so nothing runs.
    ['an empty action id alone', '/', { 'next-action': '' }, false],
    ['the mailed link (OTA-223)', LINK, {}, true],
    ['the link with no query', EMAIL_VERIFICATION_LINK.path, {}, true],
    ['the expired landing', EMAIL_LINK_LANDINGS.expired, {}, false],
    ['the try-again landing', EMAIL_LINK_LANDINGS.tryAgain, {}, false],
    ['the password page', EMAIL_LINK_LANDINGS.password, {}, false],
    ['a look-alike path', '/auth/verified', {}, false],
    ['the sign-in page', '/auth', {}, false],
    [
      'the link with an escaped letter',
      `/auth/%76erify?token=${TOKEN}`,
      {},
      true,
    ],
    [
      'the link with an escaped segment',
      `/%61uth/verify?token=${TOKEN}`,
      {},
      true,
    ],
    [
      'the link with a trailing slash',
      `/auth/verify/?token=${TOKEN}`,
      {},
      true,
    ],
  ])('%s: invoked %o', (_label, url, headers, invoked) => {
    expect(proxyInvoked(url, headers)).toBe(invoked);
  });

  it('names the mailed link by its one definition', () => {
    expect(config.matcher).toContain(EMAIL_VERIFICATION_LINK.path);
  });
});

describe('proxy with the email link throttle (OTA-223)', () => {
  it('sends the 11th opening to try-again itself: bodiless, unstored, 0 API calls, nothing passed on', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network in unit tests'));
    const { openLink } = await freshProxy();
    for (let opening = 1; opening <= 10; opening += 1) {
      expect((await openLink()).headers.get('x-middleware-next')).toBe('1');
    }

    const refused = await openLink();
    expect(refused.status).toBe(303);
    // Absolute: Next's proxy adapter runs `new NextURL(location)`, so a relative one would be a 500.
    // It turns this same-host one back into the path; the origin is WEB_PUBLIC_URL's.
    expect(refused.headers.get('location')).toBe(
      'https://otakuleague.com/auth/verify/try-again',
    );
    expect(refused.headers.get('location')).not.toContain(TOKEN);
    expect(await refused.text()).toBe('');
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(refused.headers.get('referrer-policy')).toBe('no-referrer');
    expect(refused.headers.get('set-cookie')).toBeNull();
    expect(refused.headers.get('x-middleware-next')).toBeNull();
    expect(refused.headers.get('x-middleware-rewrite')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends the 11th opening to WEB_PUBLIC_URL, never to the host the request named (OTA-226)', async () => {
    const { openLink } = await freshProxy('https://beta.otakuleague.com');
    for (let opening = 1; opening <= 10; opening += 1) await openLink();

    const refused = await openLink();
    expect(refused.status).toBe(303);
    expect(refused.headers.get('location')).toBe(
      `https://beta.otakuleague.com${EMAIL_LINK_LANDINGS.tryAgain}`,
    );
  });

  it('logs nothing on any path: openings, over the cap, a prefetch, an unknown client, POSTs (OTA-226)', async () => {
    const { postTo, openLink } = await freshProxy();
    const { reportClientIpUnknown } = await import('./src/auth/auth-reports');
    const consoleSpies = (
      ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
    ).map((level) => vi.spyOn(console, level));
    const noClient = { 'x-forwarded-for': 'unknown' };

    for (let opening = 1; opening <= 10; opening += 1) await openLink();
    expect((await openLink()).status).toBe(303);
    const prefetch = { ...VISITOR_CLICK, 'sec-purpose': 'prefetch' };
    expect((await openLink(LINK, prefetch)).status).toBe(200);
    expect(
      (await openLink(LINK, { ...VISITOR_CLICK, ...noClient })).status,
    ).toBe(200);
    expect((await postTo('/')).status).toBe(200);
    expect((await postTo('/', { ...VISITOR_POST, ...noClient })).status).toBe(
      200,
    );

    // The one report on these paths is a route tag: never the URL, its token or an address.
    expect(vi.mocked(reportClientIpUnknown).mock.calls).toEqual([
      ['action-throttle'],
    ]);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('passes every opening uncounted without a valid WEB_PUBLIC_URL', async () => {
    const { openLink } = await freshProxy('');
    for (let opening = 1; opening <= 11; opening += 1) {
      expect((await openLink()).headers.get('x-middleware-next')).toBe('1');
    }
  });

  it('counts the escaped spelling on the same 10: Next invokes the proxy on the decoded path; counted as the safe direction', async () => {
    const { openLink } = await freshProxy();
    for (let opening = 1; opening <= 10; opening += 1) {
      expect((await openLink(`/auth/%76erify?token=${TOKEN}`)).status).toBe(
        200,
      );
    }

    expect((await openLink()).status).toBe(303);
  });

  // Next's proxy adapter (16.4.6) moves `nxtP`/`nxtI`-prefixed keys onto their unprefixed name
  // before `proxy()` runs; the lint gate keeps `next/dist` (the adapter) out of tests, so these are
  // the URLs `adapter()` itself produced for `?token=<valid>&nxtPtoken=x` and for
  // `?token=<valid>&nxtPtoken=x&nxtPtoken=y`. The handler still reads `token=<valid>` for both.
  it('counts openings whose query Next rewrote (nxtP) on the same 10, with 0 API calls past it', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network in unit tests'));
    const { openLink } = await freshProxy();
    for (let opening = 1; opening <= 5; opening += 1) {
      expect(
        (await openLink(`${EMAIL_VERIFICATION_LINK.path}?token=x`)).status,
      ).toBe(200);
      expect((await openLink(EMAIL_VERIFICATION_LINK.path)).status).toBe(200);
    }

    expect((await openLink(EMAIL_VERIFICATION_LINK.path)).status).toBe(303);
    expect((await openLink()).status).toBe(303);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps all 10 openings after 60 action POSTs from the same network', async () => {
    const { postTo, openLink } = await freshProxy();
    for (let post = 1; post <= 60; post += 1) await postTo('/');
    expect((await postTo('/')).status).toBe(429);

    for (let opening = 1; opening <= 10; opening += 1) {
      expect((await openLink()).status).not.toBe(303);
    }
    expect((await openLink()).status).toBe(303);
  });

  it('keeps all 60 action POSTs after 10 openings from the same network', async () => {
    const { postTo, openLink } = await freshProxy();
    for (let opening = 1; opening <= 10; opening += 1) await openLink();
    expect((await openLink()).status).toBe(303);

    for (let post = 1; post <= 60; post += 1) {
      expect((await postTo('/')).status).not.toBe(429);
    }
    expect((await postTo('/')).status).toBe(429);
  });
});

describe('proxy with the action throttle', () => {
  it('covers an action added later on a new path with no line of its own', async () => {
    const { postTo } = await freshProxy();
    const path = '/some/new/page';

    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: path,
        headers: VISITOR_POST,
      }),
    ).toBe(true);
    for (let post = 1; post <= 60; post += 1) {
      expect((await postTo(path)).status).not.toBe(429);
    }
    expect((await postTo(path)).status).toBe(429);
  });

  it('answers a throttled POST itself: 0 API calls, 0 cookies, nothing passed on (N24)', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network in unit tests'));
    const { postTo } = await freshProxy();
    for (let post = 1; post <= 60; post += 1) {
      expect((await postTo('/')).headers.get('x-middleware-next')).toBe('1');
    }

    // An anime path: had the POST gone on, the slug door would have called the API.
    const throttled = await postTo('/anime/naruto');
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('x-middleware-next')).toBeNull();
    expect(throttled.headers.get('x-middleware-rewrite')).toBeNull();
    expect(throttled.headers.get('set-cookie')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
