// @vitest-environment node
import { notFound } from 'next/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createApiClient,
  type ApiPath,
  type CallOptions,
  type FetchFunction,
} from './client';
import { clientIpFromHeaders, type ClientIp } from './client-ip';
import { sessionTokenFrom, type SessionToken } from './session-token';

const BASE_URL = 'http://127.0.0.1:3001';

interface RecordedRequest {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** A fetch that answers every request with `status`, `bodyText` and `headers`, and records what it was asked. */
function fakeFetch(status: number, bodyText: string, headers?: HeadersInit) {
  const requests: RecordedRequest[] = [];
  const fetchFunction: FetchFunction = (input, init) => {
    requests.push({
      url: input instanceof Request ? input.url : input.toString(),
      init,
    });
    return Promise.resolve(new Response(bodyText, { status, headers }));
  };
  return { fetchFunction, requests };
}

/** A fetch that never answers and rejects only when its signal aborts, like the real one. */
const hangingFetch: FetchFunction = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      // AbortSignal.timeout aborts with a DOMException named TimeoutError, which is an Error.
      const reason: unknown = init.signal?.reason;
      reject(reason instanceof Error ? reason : new Error('aborted'));
    });
  });

/** A fetch that sends headers at once, then a body that never ends and errors only when the signal aborts. */
const stalledBodyFetch: FetchFunction = (_input, init) => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener('abort', () => {
        controller.error(init.signal?.reason);
      });
    },
  });
  return Promise.resolve(new Response(body, { status: 200 }));
};

const json = (body: unknown): string => JSON.stringify(body);

/** The error notFound() throws, which Next must receive to render the not-found page. */
function captureNotFoundSignal(): Error {
  try {
    notFound();
  } catch (signal) {
    if (signal instanceof Error) {
      return signal;
    }
  }
  throw new Error('notFound() did not throw an Error');
}

describe('call', () => {
  it('returns the parsed body on 2xx and sends a no-store GET to base URL + path', async () => {
    const { fetchFunction, requests } = fakeFetch(
      200,
      json({ title: 'Frieren' }),
    );
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call<{ title: string }>('/anime/frieren');

    expect(result).toEqual({ ok: true, data: { title: 'Frieren' } });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('http://127.0.0.1:3001/anime/frieren');
    expect(requests[0]?.init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json' },
    });
    expect(requests[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('passes explicit Next fetch options and drops the no-store default when revalidate is set', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json([]));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    await client.call('/anime', { next: { revalidate: 60, tags: ['anime'] } });
    await client.call('/anime', { cache: 'force-cache' });

    expect(requests[0]?.init).toMatchObject({
      cache: undefined,
      next: { revalidate: 60, tags: ['anime'] },
    });
    expect(requests[1]?.init).toMatchObject({ cache: 'force-cache' });
  });

  it('sends a JSON body with its content type', async () => {
    const { fetchFunction, requests } = fakeFetch(201, json({ id: 1 }));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call('/watchlist-entries', {
      method: 'POST',
      body: { animeId: 7 },
    });

    expect(result).toEqual({ ok: true, data: { id: 1 } });
    expect(requests[0]?.init).toMatchObject({
      method: 'POST',
      body: '{"animeId":7}',
      headers: { 'content-type': 'application/json' },
    });
  });

  it('maps a 404 NOT_FOUND envelope to api_error', async () => {
    const envelope = {
      error: { code: 'NOT_FOUND', message: 'Cannot GET /anime/x' },
    };
    const { fetchFunction } = fakeFetch(404, json(envelope));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call('/anime/x');

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'api_error', status: 404, error: envelope },
    });
  });

  it('maps a 400 VALIDATION_FAILED envelope to api_error with its details', async () => {
    const envelope = {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid request',
        details: [{ field: 'studio.name', message: 'name must be a string' }],
      },
    };
    const { fetchFunction } = fakeFetch(400, json(envelope));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call('/studios', { method: 'POST', body: {} });

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'api_error', status: 400, error: envelope },
    });
  });

  it('maps an HTML 502 from a proxy to invalid_response without keeping the body', async () => {
    const { fetchFunction } = fakeFetch(
      502,
      '<html><body>Bad Gateway nginx</body></html>',
    );
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call('/anime');

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 502 },
    });
    expect(JSON.stringify(result)).not.toContain('nginx');
  });

  it('maps an error status with JSON of the wrong shape to invalid_response', async () => {
    const { fetchFunction } = fakeFetch(
      500,
      json({ message: 'stack trace at /srv/app.js' }),
    );
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    const result = await client.call('/anime');

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 500 },
    });
    expect(JSON.stringify(result)).not.toContain('/srv/app.js');
  });

  it('maps a 2xx body rejected by isExpectedBody, or not JSON at all, to invalid_response', async () => {
    const isTitled = (body: unknown): body is { title: string } =>
      typeof body === 'object' &&
      body !== null &&
      'title' in body &&
      typeof body.title === 'string';
    const wrongShape = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(200, json({ title: 7 })).fetchFunction,
    });
    const notJson = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(200, 'OK').fetchFunction,
    });

    expect(
      await wrongShape.call('/anime/1', { isExpectedBody: isTitled }),
    ).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 200 },
    });
    expect(await notJson.call('/anime/1')).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 200 },
    });
  });

  it('maps a rejected fetch to network without the cause', async () => {
    const refusingFetch: FetchFunction = () =>
      Promise.reject(
        new TypeError('fetch failed', {
          cause: new Error('connect ECONNREFUSED 127.0.0.1:3001'),
        }),
      );
    const client = createApiClient({ baseUrl: BASE_URL, fetch: refusingFetch });

    expect(await client.call('/anime')).toEqual({
      ok: false,
      failure: { kind: 'network' },
    });
  });

  it('maps a request that outlives its timeout to timeout', async () => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: hangingFetch,
      defaultTimeoutMs: 60_000,
    });

    expect(await client.call('/anime', { timeoutMs: 5 })).toEqual({
      ok: false,
      failure: { kind: 'timeout' },
    });
  });

  it.each([200, 299])('treats status %i as success', async (status) => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(status, json({ id: 1 })).fetchFunction,
    });

    expect(await client.call('/anime/1')).toEqual({
      ok: true,
      data: { id: 1 },
    });
  });

  it('treats status 300 as a failure even with a JSON body', async () => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(300, json({ id: 1 })).fetchFunction,
    });

    expect(await client.call('/anime/1')).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 300 },
    });
  });

  it('returns ok with undefined data for an empty 204 body', async () => {
    // A 204 must carry a null body; new Response('', { status: 204 }) throws.
    const noContentFetch: FetchFunction = () =>
      Promise.resolve(new Response(null, { status: 204 }));
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: noContentFetch,
    });

    expect(
      await client.call('/watchlist-entries/1', { method: 'DELETE' }),
    ).toEqual({ ok: true, data: undefined });
  });

  // A success carries no status, so a caller cannot tell this from a 204 (ADR 0021 Addendum 1j, M2).
  it('returns ok with undefined data for an empty 205 body', async () => {
    const resetContentFetch: FetchFunction = () =>
      Promise.resolve(new Response(null, { status: 205 }));
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: resetContentFetch,
    });

    expect(
      await client.call('/auth/password-reset/check', { method: 'POST' }),
    ).toEqual({ ok: true, data: undefined });
  });

  it('uses the client default timeout when the call sets none', async () => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: hangingFetch,
      defaultTimeoutMs: 5,
    });

    expect(await client.call('/anime')).toEqual({
      ok: false,
      failure: { kind: 'timeout' },
    });
  });

  it('times out when the headers arrive but the body stalls', async () => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: stalledBodyFetch,
    });

    expect(await client.call('/anime', { timeoutMs: 5 })).toEqual({
      ok: false,
      failure: { kind: 'timeout' },
    });
  });

  it('maps a connection reset while reading the body to network', async () => {
    const resetBodyFetch: FetchFunction = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError('terminated'));
            },
          }),
          { status: 200 },
        ),
      );
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: resetBodyFetch,
    });

    expect(await client.call('/anime')).toEqual({
      ok: false,
      failure: { kind: 'network' },
    });
  });

  it.each([
    ['@evil.example/anime', 'https://api.example'],
    ['/anime/../admin', BASE_URL],
    ['/anime/%2E%2E/admin', BASE_URL],
    ['/anime/..\\admin', BASE_URL],
    ['/api/./health', BASE_URL],
    ['/.\t./admin', BASE_URL],
    ['/\n../admin', BASE_URL],
  ])('refuses the path %j before any request', async (path, baseUrl) => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = createApiClient({ baseUrl, fetch: fetchFunction });

    await expect(client.call(path as ApiPath)).rejects.toThrow(
      'API path must start with "/"',
    );
    expect(requests).toHaveLength(0);
  });

  it('accepts dots inside a segment and in the query string', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    await client.call('/anime/k-on..movie?from=../x');

    expect(requests[0]?.url).toBe(
      'http://127.0.0.1:3001/anime/k-on..movie?from=../x',
    );
  });

  it('keeps a protocol-relative-looking path on the configured host', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = createApiClient({ baseUrl: BASE_URL, fetch: fetchFunction });

    await client.call('//evil.example/anime');

    expect(new URL(requests[0]?.url ?? '').host).toBe('127.0.0.1:3001');
  });

  it('validates the base URL it is given, like API_BASE_URL', () => {
    expect(() =>
      createApiClient({ baseUrl: 'ftp://127.0.0.1', fetch: hangingFetch }),
    ).toThrow('API_BASE_URL is invalid');
    expect(() =>
      createApiClient({
        baseUrl: 'http://127.0.0.1:3001/',
        fetch: hangingFetch,
      }),
    ).not.toThrow();
  });

  it('throws on programming errors instead of reporting network', async () => {
    const client = createApiClient({ baseUrl: BASE_URL, fetch: hangingFetch });

    await expect(
      client.call('/anime', { method: 'POST', body: { id: BigInt(1) } }),
    ).rejects.toThrow(TypeError);
    await expect(client.call('/anime', { timeoutMs: -1 })).rejects.toThrow(
      'positive integer',
    );
    await expect(client.call('/anime', { timeoutMs: 1.5 })).rejects.toThrow(
      'positive integer',
    );
    expect(() =>
      createApiClient({ baseUrl: BASE_URL, defaultTimeoutMs: 0 }),
    ).toThrow('positive integer');
  });

  it('rethrows Next.js control-flow errors instead of reporting network', async () => {
    const notFoundSignal = captureNotFoundSignal();
    const nextFetch: FetchFunction = () => Promise.reject(notFoundSignal);
    const client = createApiClient({ baseUrl: BASE_URL, fetch: nextFetch });

    await expect(client.call('/anime')).rejects.toBe(notFoundSignal);
  });

  it('maps an empty 200 body to invalid_response', async () => {
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(200, '').fetchFunction,
    });

    expect(await client.call('/anime')).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 200 },
    });
  });

  it('keeps only the contract fields of an error envelope', async () => {
    const leakyEnvelope = {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid request',
        details: [{ field: 'name', message: 'required', value: 'secret' }],
        stack: 'Error at /srv/app.js:1',
      },
      debug: { databaseUrl: 'postgres://user:password@db' },
    };
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: fakeFetch(400, json(leakyEnvelope)).fetchFunction,
    });

    expect(await client.call('/studios')).toEqual({
      ok: false,
      failure: {
        kind: 'api_error',
        status: 400,
        error: {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Invalid request',
            details: [{ field: 'name', message: 'required' }],
          },
        },
      },
    });
  });
});

// Obviously fake: 47 characters of the allowed alphabet, never a real key.
const FAKE_KEY = 'fake-internal-api-key-for-tests-only-0123456789';
const VISITOR_IP = '203.0.113.7';

function visitorIp(value: string): ClientIp {
  const ip = clientIpFromHeaders(new Headers({ 'x-forwarded-for': value }));
  if (ip === undefined) {
    throw new Error('test setup: not a single IP address');
  }
  return ip;
}

/** The headers of a recorded request, names lowercased. */
function sentHeaders(request: RecordedRequest | undefined) {
  return Object.fromEntries(new Headers(request?.init?.headers));
}

describe('internal key and client IP (ADR 0019)', () => {
  it.each(['https://api.otakuleague.example', 'http://[::1]:3001'])(
    'sends the key on every call to %s',
    async (baseUrl) => {
      const { fetchFunction, requests } = fakeFetch(200, json({}));
      const client = createApiClient({
        baseUrl,
        fetch: fetchFunction,
        internalApiKey: FAKE_KEY,
      });

      await client.call('/anime/search?q=a');
      await client.call('/anime', { method: 'POST', body: { id: 1 } });

      expect(sentHeaders(requests[0])).toEqual({
        accept: 'application/json',
        'x-internal-api-key': FAKE_KEY,
      });
      expect(sentHeaders(requests[1])).toEqual({
        accept: 'application/json',
        'content-type': 'application/json',
        'x-internal-api-key': FAKE_KEY,
      });
    },
  );

  it('sends the client IP next to the key, on an uncached call', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = createApiClient({
      baseUrl: BASE_URL,
      fetch: fetchFunction,
      internalApiKey: FAKE_KEY,
    });

    await client.call('/anime/slugs/frieren', {
      clientIp: visitorIp(VISITOR_IP),
    });
    await client.call('/anime/slugs/frieren', {
      cache: 'no-store',
      clientIp: visitorIp('2001:db8::7'),
    });

    expect(sentHeaders(requests[0])).toMatchObject({
      'x-internal-api-key': FAKE_KEY,
      'x-client-ip': VISITOR_IP,
    });
    expect(sentHeaders(requests[1])).toMatchObject({
      'x-client-ip': '2001:db8::7',
    });
  });

  it('sends neither header without a key, as before slice 2', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = createApiClient({
      baseUrl: 'http://api.test:4000',
      fetch: fetchFunction,
    });

    await client.call('/anime/slugs/frieren', {
      clientIp: visitorIp(VISITOR_IP),
    });

    expect(sentHeaders(requests[0])).toEqual({ accept: 'application/json' });
  });

  it('refuses to build a client that would send the key in clear', () => {
    const build = () =>
      createApiClient({
        baseUrl: 'http://127.0.0.1.evil.example',
        internalApiKey: FAKE_KEY,
      });

    expect(build).toThrow(
      /^Invalid web configuration: INTERNAL_API_KEY is set but API_BASE_URL is neither https nor loopback/,
    );
    expect(build).toThrow(/^(?![\s\S]*fake-internal-api-key)/);
  });

  it('validates the key it is given, like INTERNAL_API_KEY', () => {
    expect(() =>
      createApiClient({ baseUrl: BASE_URL, internalApiKey: 'too-short' }),
    ).toThrow('INTERNAL_API_KEY is invalid');
  });

  it.each([
    ['next.revalidate', { next: { revalidate: 60 } }],
    ['next.revalidate 0', { next: { revalidate: 0 } }],
    ['cache force-cache', { cache: 'force-cache' }],
    ['cache default', { cache: 'default' }],
  ] satisfies [string, CallOptions<unknown>][])(
    'refuses a client IP on a cached call (%s), with or without a key',
    async (_label, cacheOptions) => {
      for (const internalApiKey of [FAKE_KEY, undefined]) {
        const { fetchFunction, requests } = fakeFetch(200, json({}));
        const client = createApiClient({
          baseUrl: BASE_URL,
          fetch: fetchFunction,
          internalApiKey,
        });

        const call = client.call('/anime/slugs/frieren', {
          ...cacheOptions,
          clientIp: visitorIp(VISITOR_IP),
        });

        await expect(call).rejects.toThrow(
          'clientIp is only allowed on an uncached (no-store) call',
        );
        await expect(call).rejects.toThrow(/^(?![\s\S]*203\.0\.113\.7)/);
        expect(requests).toHaveLength(0);
      }
    },
  );

  it('keeps the key and the IP out of every failure it returns', async () => {
    // A fetch whose error echoes the request, as some HTTP stacks do.
    const echoingFetch: FetchFunction = (_input, init) =>
      Promise.reject(
        new TypeError(`fetch failed: ${JSON.stringify(init?.headers)}`),
      );
    const failures = [
      createApiClient({
        baseUrl: BASE_URL,
        fetch: echoingFetch,
        internalApiKey: FAKE_KEY,
      }),
      createApiClient({
        baseUrl: BASE_URL,
        fetch: hangingFetch,
        internalApiKey: FAKE_KEY,
        defaultTimeoutMs: 1,
      }),
      createApiClient({
        baseUrl: BASE_URL,
        fetch: fakeFetch(
          404,
          json({
            error: { code: 'NOT_FOUND', message: 'Anime not found' },
            echoed: { key: FAKE_KEY, ip: VISITOR_IP },
          }),
        ).fetchFunction,
        internalApiKey: FAKE_KEY,
      }),
    ].map((client) =>
      client.call('/anime/slugs/frieren', { clientIp: visitorIp(VISITOR_IP) }),
    );

    const results = await Promise.all(failures);

    expect(results.map((result) => !result.ok && result.failure.kind)).toEqual([
      'network',
      'timeout',
      'api_error',
    ]);
    // Everything a result could show in a log, a page or a Sentry event.
    expect(JSON.stringify(results)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(results)).not.toContain(VISITOR_IP);
  });
});

// Obviously fake: 43 base64url characters, never a real session.
const FAKE_SESSION = 'fake-session-token-for-tests-only_012345678';

function session(value: string): SessionToken {
  const token = sessionTokenFrom(value);
  if (token === undefined) {
    throw new Error('test setup: not a session token');
  }
  return token;
}

/** Runs `call` and gives the message it threw, or fails the test if it did not throw. */
async function thrownMessage(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the call to throw');
}

const RATE_LIMITED = json({
  error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts' },
});

describe('session, key-required calls and Retry-After (ADR 0003 OTA-139 addendum)', () => {
  function keyedClient(fetchFunction: FetchFunction) {
    return createApiClient({
      baseUrl: BASE_URL,
      fetch: fetchFunction,
      internalApiKey: FAKE_KEY,
    });
  }

  it('sends the session as a Bearer next to the key, never cached', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    const client = keyedClient(fetchFunction);

    await client.call('/me', { session: session(FAKE_SESSION) });
    await client.call('/me', {
      cache: 'no-store',
      session: session(FAKE_SESSION),
    });

    for (const request of requests) {
      expect(sentHeaders(request)).toEqual({
        accept: 'application/json',
        'x-internal-api-key': FAKE_KEY,
        authorization: `Bearer ${FAKE_SESSION}`,
      });
      expect(request.init?.cache).toBe('no-store');
      expect(request.init?.redirect).toBe('error');
    }
  });

  it('sends a credential call with the key and no Bearer', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));

    await keyedClient(fetchFunction).call('/auth/sign-in', {
      method: 'POST',
      body: { login: 'frieren', password: 'not-a-real-password' },
      requiresInternalKey: true,
      clientIp: visitorIp(VISITOR_IP),
    });

    expect(sentHeaders(requests[0])).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'x-internal-api-key': FAKE_KEY,
      'x-client-ip': VISITOR_IP,
    });
    expect(requests[0]?.init?.cache).toBe('no-store');
  });

  it('sends exactly the five headers on a session call with a client IP and a body', async () => {
    const { fetchFunction, requests } = fakeFetch(200, json({}));

    await keyedClient(fetchFunction).call('/me/watchlist', {
      method: 'POST',
      body: { anilistId: 154587 },
      session: session(FAKE_SESSION),
      clientIp: visitorIp(VISITOR_IP),
    });

    expect(sentHeaders(requests[0])).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'x-internal-api-key': FAKE_KEY,
      'x-client-ip': VISITOR_IP,
      authorization: `Bearer ${FAKE_SESSION}`,
    });
  });

  it.each([
    ['next.revalidate 60', { next: { revalidate: 60 } }],
    ['cache force-cache', { cache: 'force-cache' }],
  ] satisfies [string, CallOptions<unknown>][])(
    'refuses a credential call on a cached call (%s)',
    async (_label, cacheOptions) => {
      const { fetchFunction, requests } = fakeFetch(200, json({}));

      const message = await thrownMessage(() =>
        keyedClient(fetchFunction).call('/auth/sign-in', {
          ...cacheOptions,
          method: 'POST',
          requiresInternalKey: true,
        }),
      );

      expect(message).toBe(
        'requiresInternalKey is only allowed on an uncached (no-store) call',
      );
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    ['next.revalidate', { next: { revalidate: 60 } }],
    ['next.revalidate 0', { next: { revalidate: 0 } }],
    ['cache force-cache', { cache: 'force-cache' }],
    ['cache default', { cache: 'default' }],
  ] satisfies [string, CallOptions<unknown>][])(
    'refuses a session on a cached call (%s), with or without a key',
    async (_label, cacheOptions) => {
      for (const internalApiKey of [FAKE_KEY, undefined]) {
        const { fetchFunction, requests } = fakeFetch(200, json({}));
        const client = createApiClient({
          baseUrl: BASE_URL,
          fetch: fetchFunction,
          internalApiKey,
        });

        const message = await thrownMessage(() =>
          client.call('/me', {
            ...cacheOptions,
            session: session(FAKE_SESSION),
          }),
        );

        expect(message).toBe(
          'session is only allowed on an uncached (no-store) call',
        );
        expect(requests).toHaveLength(0);
      }
    },
  );

  it.each([
    ['a session', { session: session(FAKE_SESSION) }],
    ['a credential', { method: 'POST', requiresInternalKey: true }],
  ] satisfies [string, CallOptions<unknown>][])(
    'refuses %s without the key, naming INTERNAL_API_KEY, before any request',
    async (_label, options) => {
      for (const baseUrl of [BASE_URL, 'http://api.test:4000']) {
        const { fetchFunction, requests } = fakeFetch(200, json({}));
        const client = createApiClient({ baseUrl, fetch: fetchFunction });

        const message = await thrownMessage(() =>
          client.call('/auth/sign-in', {
            ...options,
            body: { password: 'not-a-real-password' },
          }),
        );

        expect(message).toMatch(
          /^Invalid web configuration: INTERNAL_API_KEY is not set/,
        );
        expect(message).not.toContain(FAKE_SESSION);
        expect(message).not.toContain('not-a-real-password');
        expect(requests).toHaveLength(0);
      }
    },
  );

  it('keeps the session and the key out of every failure it returns', async () => {
    const echoingFetch: FetchFunction = (_input, init) =>
      Promise.reject(
        new TypeError(`fetch failed: ${JSON.stringify(init?.headers)}`),
      );
    const echoed = { key: FAKE_KEY, session: FAKE_SESSION };
    const clients = [
      keyedClient(echoingFetch),
      createApiClient({
        baseUrl: BASE_URL,
        fetch: hangingFetch,
        internalApiKey: FAKE_KEY,
        defaultTimeoutMs: 1,
      }),
      keyedClient(
        fakeFetch(
          401,
          json({
            error: { code: 'UNAUTHORIZED', message: 'Session expired' },
            echoed,
          }),
        ).fetchFunction,
      ),
      keyedClient(fakeFetch(500, json(echoed)).fetchFunction),
      keyedClient(
        fakeFetch(
          429,
          json({
            error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts' },
          }),
          { 'retry-after': FAKE_SESSION },
        ).fetchFunction,
      ),
    ];

    const results = await Promise.all(
      clients.map((client) =>
        client.call('/me', {
          session: session(FAKE_SESSION),
          isExpectedBody: (body): body is never => body === null,
        }),
      ),
    );

    expect(results.map((result) => !result.ok && result.failure.kind)).toEqual([
      'network',
      'timeout',
      'api_error',
      'invalid_response',
      'api_error',
    ]);
    expect(!results[4]?.ok && results[4]?.failure).not.toHaveProperty(
      'retryAfterSeconds',
    );
    expect(JSON.stringify(results)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(results)).not.toContain(FAKE_SESSION);
  });

  it.each(['1', '30', '86400'])(
    'reads Retry-After %s on a 429 envelope as whole seconds',
    async (retryAfter) => {
      const { fetchFunction } = fakeFetch(429, RATE_LIMITED, {
        'retry-after': retryAfter,
      });

      const result = await keyedClient(fetchFunction).call('/auth/sign-in', {
        method: 'POST',
        requiresInternalKey: true,
      });

      expect(result).toEqual({
        ok: false,
        failure: {
          kind: 'api_error',
          status: 429,
          error: {
            error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts' },
          },
          retryAfterSeconds: Number(retryAfter),
        },
      });
    },
  );

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['0', '0'],
    ['negative', '-30'],
    ['signed', '+30'],
    ['decimal', '1.5'],
    ['leading zero', '030'],
    ['text', '30s'],
    ['an HTTP date', 'Fri, 20 Nov 2026 12:00:00 GMT'],
    ['more than 24 h', '86401'],
    ['far too large', '999999999999'],
  ])(
    'gives no retryAfterSeconds for a Retry-After %s',
    async (_label, value) => {
      const { fetchFunction } = fakeFetch(
        429,
        RATE_LIMITED,
        value === undefined ? undefined : { 'retry-after': value },
      );

      const result = await keyedClient(fetchFunction).call('/auth/sign-in');

      expect(result.ok).toBe(false);
      expect(!result.ok && result.failure.kind).toBe('api_error');
      expect(!result.ok && result.failure).not.toHaveProperty(
        'retryAfterSeconds',
      );
    },
  );

  it('ignores Retry-After on another status or on a 429 without an envelope', async () => {
    const unavailable = await keyedClient(
      fakeFetch(
        503,
        json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Down' } }),
        { 'retry-after': '30' },
      ).fetchFunction,
    ).call('/health');
    const proxied = await keyedClient(
      fakeFetch(429, 'Too Many Requests', { 'retry-after': '30' })
        .fetchFunction,
    ).call('/health');

    expect(!unavailable.ok && unavailable.failure).not.toHaveProperty(
      'retryAfterSeconds',
    );
    expect(proxied).toEqual({
      ok: false,
      failure: { kind: 'invalid_response', status: 429 },
    });
  });
});

describe('apiClient', () => {
  // apiClient caches its instance in module state; a fresh module per test keeps tests independent.
  async function freshApiClient() {
    vi.resetModules();
    const { apiClient } = await import('./client');
    return apiClient;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('builds the client from API_BASE_URL on first use and reuses it', async () => {
    vi.stubEnv('API_BASE_URL', 'http://api.test:4000/');
    vi.stubEnv('INTERNAL_API_KEY', '');
    const { fetchFunction, requests } = fakeFetch(
      200,
      json({ status: 'ok', checks: { database: 'up' } }),
    );
    vi.stubGlobal('fetch', fetchFunction);
    const apiClient = await freshApiClient();

    const first = apiClient();
    await first.call('/health');

    expect(requests[0]?.url).toBe('http://api.test:4000/health');
    expect(apiClient()).toBe(first);
  });

  it('throws the configuration message when API_BASE_URL is missing', async () => {
    vi.stubEnv('API_BASE_URL', '');
    vi.stubEnv('INTERNAL_API_KEY', '');
    const apiClient = await freshApiClient();

    expect(() => apiClient()).toThrow('API_BASE_URL is missing');
  });

  it('throws the configuration message when API_BASE_URL is invalid', async () => {
    vi.stubEnv('API_BASE_URL', 'ftp://127.0.0.1');
    vi.stubEnv('INTERNAL_API_KEY', '');
    const apiClient = await freshApiClient();

    expect(() => apiClient()).toThrow('API_BASE_URL is invalid');
  });

  it('sends INTERNAL_API_KEY from the environment on every call', async () => {
    vi.stubEnv('API_BASE_URL', 'https://api.test:4000');
    vi.stubEnv('INTERNAL_API_KEY', FAKE_KEY);
    const { fetchFunction, requests } = fakeFetch(200, json({}));
    vi.stubGlobal('fetch', fetchFunction);
    const apiClient = await freshApiClient();

    await apiClient().call('/anime/lists/top');

    expect(sentHeaders(requests[0])['x-internal-api-key']).toBe(FAKE_KEY);
  });

  it('throws a message naming INTERNAL_API_KEY, never its value, when it cannot be used', async () => {
    vi.stubEnv('API_BASE_URL', 'http://api.test:4000');
    vi.stubEnv('INTERNAL_API_KEY', FAKE_KEY);
    const apiClient = await freshApiClient();

    expect(() => apiClient()).toThrow(
      'INTERNAL_API_KEY is set but API_BASE_URL',
    );
    expect(() => apiClient()).toThrow(/^(?![\s\S]*fake-internal-api-key)/);
  });
});
