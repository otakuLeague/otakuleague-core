// @vitest-environment node
import type { ApiError } from '@otakuleague/shared-types';
import { describe, expect, it } from 'vitest';
import type { ApiFailure, ApiResult } from './client';
import { routeAnswerFrom, routeRefusal } from './route-answer';

const failed = (failure: ApiFailure): ApiResult<never> => ({
  ok: false,
  failure,
});
const apiError = (
  status: number,
  error: ApiError['error'],
  retryAfterSeconds?: number,
): ApiResult<never> =>
  failed({
    kind: 'api_error',
    status,
    error: { error },
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const UNAVAILABLE = {
  error: {
    code: 'SERVICE_UNAVAILABLE',
    message: 'The service is temporarily unavailable. Try again later.',
  },
} as const;
const validation = {
  code: 'VALIDATION_FAILED',
  message: 'limit must not be greater than 50',
  details: [{ field: 'limit', message: 'limit must not be greater than 50' }],
} as const;

async function read(response: Response) {
  return {
    status: response.status,
    body: (await response.json()) as unknown,
    retryAfter: response.headers.get('retry-after'),
  };
}

describe('routeAnswerFrom', () => {
  it.each([
    ['a page', { kind: 'top', entries: [{ anilistId: 19 }] }],
    ['an empty page', { kind: 'top', entries: [] }],
  ])('answers 200 with the data for %s', async (_name, data) => {
    expect(await read(routeAnswerFrom({ ok: true, data }))).toEqual({
      status: 200,
      body: data,
      retryAfter: null,
    });
  });

  it.each([
    [400, validation],
    [404, { code: 'ANIME_NOT_FOUND', message: 'No anime.' }],
    [500, { code: 'INTERNAL_ERROR', message: 'Something failed.' }],
    [503, UNAVAILABLE.error],
    [403, { code: 'SIGN_UP_CLOSED', message: 'Closed.' }],
  ] as const)('relays an API %i with its envelope', async (status, error) => {
    expect(await read(routeAnswerFrom(apiError(status, error)))).toEqual({
      status,
      body: { error },
      retryAfter: null,
    });
  });

  it('rebuilds the envelope from contract fields only', async () => {
    const error = { code: 'NOT_FOUND', message: 'No.', stack: 'at x' } as const;

    expect((await read(routeAnswerFrom(apiError(404, error)))).body).toEqual({
      error: { code: 'NOT_FOUND', message: 'No.' },
    });
  });

  it.each([
    [7, '7'],
    [undefined, null],
  ])(
    're-sends Retry-After on a 429 only from retryAfterSeconds (%j)',
    async (seconds, header) => {
      const error = {
        code: 'TOO_MANY_REQUESTS',
        message: 'Slow down.',
      } as const;

      expect(
        await read(routeAnswerFrom(apiError(429, error, seconds))),
      ).toEqual({
        status: 429,
        body: { error },
        retryAfter: header,
      });
      expect(
        (await read(routeAnswerFrom(apiError(503, UNAVAILABLE.error, 7))))
          .retryAfter,
      ).toBeNull();
    },
  );

  it.each([
    [
      'the API refusing the internal key',
      apiError(403, { code: 'INTERNAL_KEY_REQUIRED', message: 'Key.' }),
      503,
    ],
    ['a bad API body', failed({ kind: 'invalid_response', status: 200 }), 502],
    [
      'an envelope outside 400-599',
      apiError(304, { code: 'NOT_FOUND', message: 'x' }),
      502,
    ],
    ['a network failure', failed({ kind: 'network' }), 503],
    ['a timeout', failed({ kind: 'timeout' }), 504],
  ])(
    'answers %s with SERVICE_UNAVAILABLE %i',
    async (_name, result, status) => {
      expect(await read(routeAnswerFrom(result))).toEqual({
        status,
        body: UNAVAILABLE,
        retryAfter: null,
      });
    },
  );
});

describe('every route answer', () => {
  it.each([
    routeAnswerFrom({ ok: true, data: {} }),
    routeAnswerFrom(
      apiError(429, { code: 'TOO_MANY_REQUESTS', message: 'x' }, 3),
    ),
    routeAnswerFrom(failed({ kind: 'network' })),
    routeRefusal('VALIDATION_FAILED', 400),
  ])('is private, no-store, JSON and never sets a cookie', (response) => {
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('routeRefusal', () => {
  it('answers 400 VALIDATION_FAILED with its details', async () => {
    const details = [{ field: 'kind', message: 'kind must be one of top' }];

    expect(await read(routeRefusal('VALIDATION_FAILED', 400, details))).toEqual(
      {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'The request is invalid.',
            details,
          },
        },
        retryAfter: null,
      },
    );
  });
});
