// @vitest-environment node
import { EMAIL_VERIFICATION_LINK } from '@otakuleague/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createActionThrottle,
  createActionThrottleKeyer,
} from './action-throttle';
import {
  actionClientSourceOf,
  type ActionClientSource,
  type ProxyGuardVerdict,
} from './action-throttle-guard';
import { EMAIL_LINK_LANDINGS } from './email-link';
import {
  createVerifyLinkThrottleGuard,
  VERIFY_LINK_SITE_THROTTLE_CONFIG,
  VERIFY_LINK_THROTTLE_CONFIG,
} from './verify-link-throttle-guard';
import {
  parseWebPublicUrl,
  readOptionalWebPublicUrl,
  type WebPublicUrl,
} from './web-public-url';

const TOKEN = 'Vk3'.padEnd(43, 'q');
const LINK_URL = `https://otakuleague.com${EMAIL_VERIFICATION_LINK.path}?${EMAIL_VERIFICATION_LINK.tokenParam}=${TOKEN}`;
const VISITOR = '203.0.113.7';
const WINDOW_MS = 15 * 60_000;
/** What a browser sends when a person opens the link from a mail. */
const CLICK = {
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
  'sec-fetch-site': 'none',
};
type HeaderOverrides = Readonly<Record<string, string | undefined>>;
interface Opening {
  readonly url?: string;
  readonly method?: string;
  readonly headers?: HeaderOverrides;
  readonly ip?: string;
}

/** Another host than the request's, so the test shows `Location` never comes from the request. */
const CONFIGURED = parseWebPublicUrl('https://beta.otakuleague.com');

function setup(
  source: ActionClientSource = 'vercel',
  webPublicUrl: () => WebPublicUrl | undefined = () => CONFIGURED,
) {
  const clock = { at: 1_000_000 };
  const now = () => clock.at;
  const perNetwork = createActionThrottle(VERIFY_LINK_THROTTLE_CONFIG, now);
  const perSite = createActionThrottle(VERIFY_LINK_SITE_THROTTLE_CONFIG, now);
  const guard = createVerifyLinkThrottleGuard({
    keyOf: createActionThrottleKeyer(new Uint8Array(32).fill(7)),
    perNetwork,
    perSite,
    clientSource: () => source,
    webPublicUrl,
  });
  const open = (opening?: Opening) => guard(linkRequest(opening));
  const openMany = (times: number, opening?: Opening) =>
    Array.from({ length: times }, () => open(opening));
  return { clock, perNetwork, perSite, guard, open, openMany };
}

function linkRequest({
  url = LINK_URL,
  method = 'GET',
  headers: overrides = {},
  ip = VISITOR,
}: Opening = {}): Request {
  const all = { 'x-forwarded-for': ip, ...CLICK, ...overrides };
  const headers = Object.entries(all).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, value] as [string, string]],
  );
  return new Request(url, { method, headers });
}

const statusOf = (verdict: ProxyGuardVerdict) =>
  verdict.kind === 'pass' ? 'pass' : verdict.response.status;
const passCount = (verdicts: readonly ProxyGuardVerdict[]) =>
  verdicts.filter((verdict) => verdict.kind === 'pass').length;
function responseOf(verdict: ProxyGuardVerdict): Response {
  if (verdict.kind === 'pass') throw new Error('expected an answer');
  return verdict.response;
}

// For the real link handler (AC3): the request's headers, no cookie, no report.
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(incoming.headers),
  cookies: () => Promise.resolve({ get: () => undefined, set: vi.fn() }),
}));
vi.mock('./auth-reports', () => ({
  reportClientIpUnknown: vi.fn(),
  reportAuthCallFault: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the cap', () => {
  it('is 10 per network every 15 minutes, with room for 10,000 networks', () => {
    expect(VERIFY_LINK_THROTTLE_CONFIG).toEqual({
      limit: 10,
      windowMs: WINDOW_MS,
      maxEntries: 10_000,
    });
  });

  it('lets the 1st and the 10th through and sends the 11th to try-again', () => {
    const { open, openMany } = setup();

    expect(statusOf(open())).toBe('pass');
    expect(passCount(openMany(8))).toBe(8);
    expect(statusOf(open())).toBe('pass');
    const refused = responseOf(open());
    expect(refused.status).toBe(303);
    expect(refused.headers.get('location')).toBe(
      `https://beta.otakuleague.com${EMAIL_LINK_LANDINGS.tryAgain}`,
    );
  });

  it('gives a Location Next can parse on its own, with no token', () => {
    const { open, openMany } = setup();
    openMany(10);

    // Next's proxy adapter runs `new NextURL(location)`: a relative Location throws (a 500).
    const location = responseOf(open()).headers.get('location') ?? '';
    expect(new URL(location).origin).toBe(CONFIGURED.origin);
    expect(location).not.toContain(TOKEN);
  });

  it('does not count a refused opening: the next window holds exactly 10 again', () => {
    const { clock, openMany } = setup();
    openMany(10);

    expect(passCount(openMany(50))).toBe(0);
    clock.at += WINDOW_MS;
    expect(passCount(openMany(11))).toBe(10);
  });

  it('starts again when the window ends, not a millisecond before', () => {
    const { clock, open, openMany } = setup();
    openMany(10);

    clock.at += WINDOW_MS - 1;
    expect(statusOf(open())).toBe(303);
    clock.at += 1;
    expect(statusOf(open())).toBe('pass');
  });

  it('counts per IPv6 /64: another /64 of the same /48 keeps its own 10', () => {
    const { open, openMany } = setup();
    openMany(10, { ip: '2001:db8:1:2::1' });

    expect(statusOf(open({ ip: '2001:db8:1:2::ffff' }))).toBe(303);
    expect(passCount(openMany(10, { ip: '2001:db8:1:3::1' }))).toBe(10);
    expect(passCount(openMany(10, { ip: '2001:db8:1:4::1' }))).toBe(10);
    expect(statusOf(open({ ip: '198.51.100.1' }))).toBe('pass');
  });
});

describe('the IPv6 /48 tier (OTA-226)', () => {
  const networkInSite = (n: number) => `2001:db8:1:${String(n)}::1`;
  const fillSite = (openMany: ReturnType<typeof setup>['openMany']) => {
    for (let n = 1; n <= 5; n += 1) {
      expect(passCount(openMany(10, { ip: networkInSite(n) }))).toBe(10);
    }
  };

  it('is 50 per /48 every 15 minutes: five /64s at their whole cap', () => {
    expect(VERIFY_LINK_SITE_THROTTLE_CONFIG).toEqual({
      limit: 50,
      windowMs: WINDOW_MS,
      maxEntries: 10_000,
    });
  });

  it('sends the 51st opening from one /48 to try-again, before its fresh /64 counts', () => {
    const { perNetwork, open, openMany } = setup();
    fillSite(openMany);

    const refused = responseOf(open({ ip: networkInSite(6) }));
    expect(refused.status).toBe(303);
    expect(refused.headers.get('location')).toBe(
      `${CONFIGURED.origin}${EMAIL_LINK_LANDINGS.tryAgain}`,
    );
    expect(perNetwork.size()).toBe(5);
  });

  it('never spends the /48 on openings its /64 refused', () => {
    const { open, openMany } = setup();

    expect(passCount(openMany(40, { ip: networkInSite(9) }))).toBe(10);
    for (let n = 1; n <= 4; n += 1) {
      expect(passCount(openMany(10, { ip: networkInSite(n) }))).toBe(10);
    }
    expect(statusOf(open({ ip: networkInSite(5) }))).toBe(303);
  });

  it('leaves another /48 and IPv4 alone, and opens again when the window ends', () => {
    const { clock, open, openMany } = setup();
    fillSite(openMany);

    expect(passCount(openMany(10, { ip: '2001:db8:2:1::1' }))).toBe(10);
    expect(statusOf(open({ ip: '198.51.100.1' }))).toBe('pass');
    clock.at += WINDOW_MS;
    expect(statusOf(open({ ip: networkInSite(6) }))).toBe('pass');
  });

  it.each<[string, ActionClientSource, string]>([
    ['IPv4', 'vercel', VISITOR],
    ['IPv4-mapped IPv6', 'vercel', '::ffff:203.0.113.7'],
    ['one machine, an IPv6 header ignored', 'one_machine', networkInSite(1)],
  ])('never counts %s on a /48', (_label, source, ip) => {
    const { perNetwork, perSite, open } = setup(source);
    open({ ip });

    expect(perNetwork.size()).toBe(1);
    expect(perSite.size()).toBe(0);
  });
});

describe('what is never counted (the handler makes 0 calls for it)', () => {
  it.each<[string, Opening]>([
    ['a prefetch', { headers: { 'sec-purpose': 'prefetch' } }],
    ['a legacy prefetch', { headers: { purpose: 'prefetch' } }],
    ['a HEAD', { method: 'HEAD' }],
    ['a POST', { method: 'POST' }],
    [
      'an image tag',
      { headers: { 'sec-fetch-dest': 'image', 'sec-fetch-mode': 'no-cors' } },
    ],
    ['a frame', { headers: { 'sec-fetch-dest': 'iframe' } }],
    [
      'a fetch',
      { headers: { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } },
    ],
    [
      'a landing',
      {
        url: `https://otakuleague.com${EMAIL_LINK_LANDINGS.tryAgain}?token=${TOKEN}`,
      },
    ],
    [
      'another path',
      { url: `https://otakuleague.com/auth/verify/x?token=${TOKEN}` },
    ],
    [
      'the sign-in page',
      { url: `https://otakuleague.com/auth?token=${TOKEN}` },
    ],
    [
      'an unknown client on Vercel',
      { headers: { 'x-forwarded-for': undefined } },
    ],
    ['a list of addresses on Vercel', { ip: '203.0.113.7, 198.51.100.1' }],
    [
      'a path that cannot be decoded',
      { url: `https://otakuleague.com/auth/verify%?token=${TOKEN}` },
    ],
    [
      'a landing spelled with escapes',
      { url: `https://otakuleague.com/auth/verify/%74ry-again?token=${TOKEN}` },
    ],
  ])('%s passes uncounted, the cap reached or not', (_label, opening) => {
    const { perNetwork, openMany } = setup();

    expect(passCount(openMany(30, opening))).toBe(30);
    expect(perNetwork.size()).toBe(0);
    expect(passCount(openMany(11))).toBe(10);
    expect(passCount(openMany(5, opening))).toBe(5);
  });

  it('lets the click through after 10 prefetches of the same link', () => {
    const { open, openMany } = setup();

    openMany(10, { headers: { 'sec-purpose': 'prefetch;prerender' } });
    expect(statusOf(open())).toBe('pass');
  });

  it('counts an opening from a mail app that sends no Fetch Metadata', () => {
    const noMetadata = {
      'sec-fetch-mode': undefined,
      'sec-fetch-dest': undefined,
      'sec-fetch-site': undefined,
    };
    const { open, openMany } = setup();

    expect(passCount(openMany(10, { headers: noMetadata }))).toBe(10);
    expect(statusOf(open({ headers: noMetadata }))).toBe(303);
  });
});

describe('the query, never read (Next rewrites the one the proxy sees)', () => {
  const LINK_PATH = `https://otakuleague.com${EMAIL_VERIFICATION_LINK.path}`;

  it.each<[string, string]>([
    ['no query', ''],
    ['a short token', `?token=${TOKEN.slice(1)}`],
    ['an empty token', '?token='],
    ['two tokens', `?token=${TOKEN}&token=${TOKEN}`],
    ['another key only', '?t=1'],
    // As Next 16.4.6's proxy adapter hands them over (run on `adapter()` itself; the lint gate
    // keeps `next/dist` out of tests): `?token=<valid>&nxtPtoken=x` becomes `?token=x`, and
    // `?token=<valid>&nxtPtoken=x&nxtPtoken=y` loses every key, while the handler still reads
    // `token=<valid>` and calls the API.
    ['the proxy view of one nxtPtoken', '?token=x'],
    ['the proxy view of a repeated nxtPtoken', ''],
    ['the proxy view of nxtItoken', '?token=y'],
    [
      'a repeated nxtPtoken, as sent',
      `?token=${TOKEN}&nxtPtoken=x&nxtPtoken=y`,
    ],
    ['an nxtPtoken alone, as sent', '?nxtPtoken=x'],
  ])('counts %s on the same budget as the plain link', (_label, query) => {
    const { perNetwork, open, openMany } = setup();
    const url = `${LINK_PATH}${query}`;

    expect(passCount(openMany(5, { url }))).toBe(5);
    expect(perNetwork.size()).toBe(1);
    expect(passCount(openMany(5))).toBe(5);
    expect(statusOf(open({ url }))).toBe(303);
    expect(statusOf(open())).toBe(303);
  });

  it('sends a flood with a rewritten query to try-again after 10, like any opening', () => {
    const { open, openMany } = setup();
    const url = `${LINK_PATH}?token=${TOKEN}&nxtPtoken=x&nxtPtoken=y`;

    expect(passCount(openMany(10, { url }))).toBe(10);
    expect(responseOf(open({ url })).headers.get('location')).toBe(
      `${CONFIGURED.origin}${EMAIL_LINK_LANDINGS.tryAgain}`,
    );
  });
});

describe('the path as Next matches it (decoded, one trailing slash)', () => {
  it.each<[string, string]>([
    ['an escaped letter', '/auth/%76erify'],
    ['an escaped first segment', '/%61uth/verify'],
    ['an escaped slash', '/auth%2Fverify'],
    ['a trailing slash', '/auth/verify/'],
  ])('counts %s on the same budget as the plain link', (_label, path) => {
    const { open, openMany } = setup();
    const url = `https://otakuleague.com${path}?token=${TOKEN}`;

    expect(passCount(openMany(5, { url }))).toBe(5);
    expect(passCount(openMany(5))).toBe(5);
    expect(statusOf(open({ url }))).toBe(303);
    expect(statusOf(open())).toBe(303);
  });
});

describe('the configured origin (WEB_PUBLIC_URL)', () => {
  it('passes uncounted without one: the handler makes 0 calls there', () => {
    const { perNetwork, openMany } = setup('vercel', () => undefined);

    expect(passCount(openMany(30))).toBe(30);
    expect(perNetwork.size()).toBe(0);
  });

  it('puts the 303 under it, never under a hostile Host or X-Forwarded-Host', () => {
    const { open, openMany } = setup();
    const hostile: Opening = {
      url: `https://evil.example${EMAIL_VERIFICATION_LINK.path}?token=${TOKEN}`,
      headers: {
        host: 'evil.example',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-proto': 'http',
      },
    };
    openMany(10, hostile);

    const location = responseOf(open(hostile)).headers.get('location') ?? '';
    expect(location.startsWith(`${CONFIGURED.origin}/`)).toBe(true);
    expect(location).not.toContain('evil');
  });
});

// AC3: the guard may count an opening the handler then answers with 0 calls (a preview, say), but
// never lets one through uncounted that reaches the API. Each row runs the real `verifyEmailLink`
// (only fetch, cookies and reports faked) and the guard on the same request and env, so the
// handler's own preview, WEB_PUBLIC_URL and client IP rules decide; `handlerCalls` is checked
// against it, so the table cannot pass with no call at all.
describe('every opening the handler sends to the API is counted', () => {
  const PLATFORM_UNSET = {
    VERCEL: undefined,
    VERCEL_ENV: undefined,
    WEB_PUBLIC_URL: undefined,
  };
  const API = {
    API_BASE_URL: 'https://api.otakuleague.test',
    INTERNAL_API_KEY: 'fake-internal-api-key-for-tests-only-0123456789',
  };
  const PRODUCTION = { VERCEL: '1', VERCEL_ENV: 'production' };
  const PREVIEW = { VERCEL: '1', VERCEL_ENV: 'preview' };
  const HTTPS = { WEB_PUBLIC_URL: 'https://otakuleague.com' };
  const LOOPBACK = { WEB_PUBLIC_URL: 'http://localhost:3000' };
  const INVALID = { WEB_PUBLIC_URL: 'https://otakuleague.com/x' };
  const IPV6 = '2001:db8:1:2::1';
  const LIST = `${VISITOR}, 198.51.100.1`;

  it.each<[string, boolean, Record<string, string>, string | undefined]>([
    ['production, https, IPv4', true, { ...PRODUCTION, ...HTTPS }, VISITOR],
    ['production, https, IPv6', true, { ...PRODUCTION, ...HTTPS }, IPV6],
    [
      'production, https, no address',
      false,
      { ...PRODUCTION, ...HTTPS },
      undefined,
    ],
    ['production, https, a list', false, { ...PRODUCTION, ...HTTPS }, LIST],
    ['production, no WEB_PUBLIC_URL', false, PRODUCTION, VISITOR],
    [
      'production, an invalid one',
      false,
      { ...PRODUCTION, ...INVALID },
      VISITOR,
    ],
    [
      'production, loopback http',
      false,
      { ...PRODUCTION, ...LOOPBACK },
      VISITOR,
    ],
    ['a preview, https', false, { ...PREVIEW, ...HTTPS }, VISITOR],
    ['a preview, no WEB_PUBLIC_URL', false, PREVIEW, IPV6],
    ['one machine, no address', true, LOOPBACK, undefined],
    ['one machine, an address sent by hand', true, LOOPBACK, IPV6],
    ['off Vercel, https', false, HTTPS, VISITOR],
    ['off Vercel, an invalid one', false, INVALID, IPV6],
    ['off Vercel, nothing set', false, {}, undefined],
  ])(
    '%s: the handler calls the API: %s',
    async (_label, handlerCalls, env, address) => {
      for (const [name, value] of Object.entries({
        ...PLATFORM_UNSET,
        ...API,
        ...env,
      })) {
        vi.stubEnv(name, value);
      }
      const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')));
      vi.stubGlobal('fetch', fetchSpy);
      vi.resetModules();
      const { verifyEmailLink } = await import('./verify-email-link');
      const { perNetwork, guard } = setup(actionClientSourceOf(env), () =>
        readOptionalWebPublicUrl(env),
      );
      const request = linkRequest({ headers: { 'x-forwarded-for': address } });
      incoming.headers = request.headers;

      guard(request);
      await verifyEmailLink(request);
      const apiCalls = fetchSpy.mock.calls.length;
      const counted = perNetwork.size() === 1;
      expect(apiCalls).toBe(handlerCalls ? 1 : 0);
      expect({ apiCalls, counted }).not.toEqual({
        apiCalls: 1,
        counted: false,
      });
    },
  );
});

describe('where the client comes from', () => {
  it('on one machine, counts every opening under the loopback key, whatever the header says', () => {
    const { open } = setup('one_machine');

    for (let host = 1; host <= 10; host += 1) {
      expect(statusOf(open({ ip: `198.51.100.${host}` }))).toBe('pass');
    }
    expect(statusOf(open({ headers: { 'x-forwarded-for': undefined } }))).toBe(
      303,
    );
  });

  it('on another host, passes uncounted: the handler refuses with 0 calls there', () => {
    const { perNetwork, openMany } = setup('other_host');

    expect(passCount(openMany(30))).toBe(30);
    expect(perNetwork.size()).toBe(0);
  });
});

describe('memory and privacy', () => {
  it('drops ended windows on every pass, even one that is no link opening', () => {
    const { clock, perNetwork, open } = setup();
    open();
    expect(perNetwork.size()).toBe(1);

    clock.at += WINDOW_MS;
    open({ url: 'https://otakuleague.com/anime/naruto' });
    expect(perNetwork.size()).toBe(0);
  });

  it('answers bodiless, no-store and with no token, address or cookie, and logs nothing', async () => {
    const consoleSpies = (
      ['log', 'info', 'warn', 'error', 'debug'] as const
    ).map((level) => vi.spyOn(console, level));
    const { openMany, open } = setup();
    openMany(10);

    const response = responseOf(open());
    const headerText = JSON.stringify([...response.headers.entries()]);
    expect(await response.text()).toBe('');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(headerText).not.toContain(TOKEN);
    expect(headerText).not.toContain(VISITOR);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
