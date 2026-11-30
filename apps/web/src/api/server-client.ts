import 'server-only';
import { createApiClient, type ApiClient } from './client';
import { readApiBaseUrl, readInternalApiKey } from './config';

// The server half of the client (ADR 0003 OTA-184 addendum): the env reads and the app-wide
// instance live here, so a client component that imports it fails the build, and the internal key
// can never be read into a browser bundle. client.ts keeps the isomorphic factory and the only fetch.

let defaultClient: ApiClient | undefined;

/** The app-wide client, built on first use so a missing or invalid variable fails with its own message. */
export function apiClient(): ApiClient {
  defaultClient ??= createApiClient({
    baseUrl: readApiBaseUrl(process.env),
    internalApiKey: readInternalApiKey(process.env),
  });
  return defaultClient;
}
