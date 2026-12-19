// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchFunction } from './client';

// Obviously fake: 47 characters of the allowed alphabet, never a real key.
const FAKE_KEY = 'fake-internal-api-key-for-tests-only-0123456789';

/** A fetch that answers 200 `{}` and records each URL and its headers. */
function recordingFetch() {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchFunction: FetchFunction = (input, init) => {
    requests.push({
      url: input instanceof Request ? input.url : input.toString(),
      headers: Object.fromEntries(new Headers(init?.headers)),
    });
    return Promise.resolve(new Response('{}', { status: 200 }));
  };
  return { fetchFunction, requests };
}

// apiClient caches its instance in module state; a fresh module per test keeps tests independent.
async function freshApiClient(apiBaseUrl: string, internalApiKey = '') {
  vi.stubEnv('API_BASE_URL', apiBaseUrl);
  vi.stubEnv('INTERNAL_API_KEY', internalApiKey);
  vi.resetModules();
  const { apiClient } = await import('./server-client');
  return apiClient;
}

describe('apiClient', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('builds the client from API_BASE_URL on first use and reuses it', async () => {
    const { fetchFunction, requests } = recordingFetch();
    vi.stubGlobal('fetch', fetchFunction);
    const apiClient = await freshApiClient('http://api.test:4000/');

    const first = apiClient();
    await first.call('/health');

    expect(requests[0]?.url).toBe('http://api.test:4000/health');
    expect(apiClient()).toBe(first);
  });

  it.each([
    ['', 'API_BASE_URL is missing'],
    ['ftp://127.0.0.1', 'API_BASE_URL is invalid'],
  ])(
    'throws the configuration message for API_BASE_URL %j',
    async (value, message) => {
      const apiClient = await freshApiClient(value);

      expect(() => apiClient()).toThrow(message);
    },
  );

  it('sends INTERNAL_API_KEY from the environment on every call', async () => {
    const { fetchFunction, requests } = recordingFetch();
    vi.stubGlobal('fetch', fetchFunction);
    const apiClient = await freshApiClient('https://api.test:4000', FAKE_KEY);

    await apiClient().call('/anime/lists/top');

    expect(requests[0]?.headers['x-internal-api-key']).toBe(FAKE_KEY);
  });

  it('throws a message naming INTERNAL_API_KEY, never its value, when it cannot be used', async () => {
    const apiClient = await freshApiClient('http://api.test:4000', FAKE_KEY);

    expect(() => apiClient()).toThrow(
      'INTERNAL_API_KEY is set but API_BASE_URL',
    );
    expect(() => apiClient()).toThrow(/^(?![\s\S]*fake-internal-api-key)/);
  });
});
