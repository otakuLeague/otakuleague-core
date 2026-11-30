// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchFunction } from '../../../../../src/api/client';

// headers() in Next reads the incoming request; here it reads the same headers the test sends.
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(incoming.headers),
}));

// Obviously fake: 47 characters of the allowed alphabet, never a real key.
const FAKE_KEY = 'fake-internal-api-key-for-tests-only-0123456789';
const PAGE = { kind: 'airing', entries: [], nextCursor: null };
// Everything a browser (or an attacker) can put on the request; none of it may reach the API.
const BROWSER_HEADERS = {
  cookie: '__Host-ol_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  authorization: 'Bearer AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'x-client-ip': '198.51.100.9',
  'x-forwarded-for': '203.0.113.7',
  'x-internal-api-key': 'browser-supplied-key-browser-supplied-key-0000',
  origin: 'https://evil.example',
  referer: 'https://evil.example/page',
  'user-agent': 'attacker/1.0',
};

const sent: { url: string; headers: Record<string, string> }[] = [];

/** Stubs the global fetch the real client uses with `answer`, recording each call. */
function apiAnswers(answer: () => Promise<Response>) {
  const fetchFunction: FetchFunction = (input, init) => {
    sent.push({
      url: input instanceof Request ? input.url : input.toString(),
      headers: Object.fromEntries(new Headers(init?.headers)),
    });
    return answer();
  };
  vi.stubGlobal('fetch', fetchFunction);
}
const json = (status: number, body: unknown, headers?: HeadersInit) => () =>
  Promise.resolve(Response.json(body, { status, headers }));

async function get(path: string, { key = '' } = {}) {
  // The key only goes to an https or loopback API.
  vi.stubEnv(
    'API_BASE_URL',
    key === '' ? 'http://api.test:4000' : 'https://api.test',
  );
  vi.stubEnv('INTERNAL_API_KEY', key);
  vi.resetModules();
  const { GET } = await import('./route');
  const url = new URL(path, 'https://beta.otakuleague.com');
  incoming.headers = new Headers(BROWSER_HEADERS);
  const kind = url.pathname.split('/').at(-1) ?? '';
  return GET(new Request(url, { headers: incoming.headers }), {
    params: Promise.resolve({ kind }),
  });
}

const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
  (method) => vi.spyOn(console, method),
);

beforeEach(() => {
  sent.length = 0;
  vi.stubEnv('VERCEL', '');
});

afterEach(() => {
  // Nothing is logged: no header, query or body of the request ever reaches a log line.
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/anime/lists/:kind', () => {
  it.each([
    '/api/anime/lists/AIRING?limit=12',
    '/api/anime/lists/airing?limit=51',
    '/api/anime/lists/airing',
  ])('answers 400 to %s with no API call', async (path) => {
    apiAnswers(json(200, PAGE));
    const response = await get(path);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(sent).toEqual([]);
  });

  it('asks the API for the list and limit only, and sends nothing the browser sent', async () => {
    apiAnswers(json(200, PAGE, { 'set-cookie': 'api=1' }));
    const response = await get(
      '/api/anime/lists/airing?limit=12&cursor=x&genre=Drama&season=FALL',
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAGE);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(sent).toEqual([
      {
        url: 'http://api.test:4000/anime/lists/airing?limit=12',
        headers: { accept: 'application/json' },
      },
    ]);
  });

  it("with VERCEL=1 and the key, sends Vercel's x-forwarded-for as the client IP, never the browser's x-client-ip", async () => {
    vi.stubEnv('VERCEL', '1');
    apiAnswers(json(200, PAGE));
    await get('/api/anime/lists/top?limit=1', { key: FAKE_KEY });

    expect(sent.map(({ headers }) => headers)).toEqual([
      {
        accept: 'application/json',
        'x-internal-api-key': FAKE_KEY,
        'x-client-ip': '203.0.113.7',
      },
    ]);
  });

  it('keeps the API 429 and its Retry-After', async () => {
    const error = {
      code: 'ANIME_LIST_VISITOR_LIMIT_REACHED',
      message: 'Wait.',
    };
    apiAnswers(json(429, { error }, { 'retry-after': '9' }));
    const response = await get('/api/anime/lists/top?limit=50');

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('9');
    expect(await response.json()).toEqual({ error });
  });

  it.each([
    ['a network failure', new TypeError('fetch failed'), 503],
    ['a timeout', new DOMException('timed out', 'TimeoutError'), 504],
  ])('answers %s with %i SERVICE_UNAVAILABLE', async (_name, cause, status) => {
    apiAnswers(() => Promise.reject(cause));
    const response = await get('/api/anime/lists/trending?limit=12');

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({
      error: { code: 'SERVICE_UNAVAILABLE' },
    });
  });
});
