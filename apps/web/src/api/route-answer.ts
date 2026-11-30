import 'server-only';
import type { ApiError, ValidationIssue } from '@otakuleague/shared-types';
import { copyApiError, type ApiFailure, type ApiResult } from './client';

// The one way an app/api route handler answers (ADR 0017): private and never stored (TanStack's is
// the only cache), never a Set-Cookie, and only an envelope rebuilt from contract fields.

const UNAVAILABLE_MESSAGE =
  'The service is temporarily unavailable. Try again later.';

function answer(
  body: unknown,
  status: number,
  retryAfterSeconds?: number,
): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'private, no-store',
      ...(retryAfterSeconds === undefined
        ? {}
        : { 'retry-after': String(retryAfterSeconds) }),
    },
  });
}

/** The handler's own refusals in 2a; 2c adds UNAUTHORIZED and the foreign-Origin 403 with their own messages. */
export type RouteRefusalCode = 'VALIDATION_FAILED' | 'SERVICE_UNAVAILABLE';

/** A refusal of the handler's own, in the API's envelope: details only on VALIDATION_FAILED. */
export function routeRefusal(
  code: RouteRefusalCode,
  status: number,
  details: readonly ValidationIssue[] = [],
): Response {
  const envelope: ApiError =
    code === 'VALIDATION_FAILED'
      ? { error: { code, message: 'The request is invalid.', details } }
      : { error: { code, message: UNAVAILABLE_MESSAGE } };
  return answer(envelope, status);
}

/**
 * 403 INTERNAL_KEY_REQUIRED is the API refusing the web server's own key: never relayed. A status
 * outside 400–599 cannot carry an envelope, so it is treated as a bad answer.
 */
function failureAnswer(failure: ApiFailure): Response {
  switch (failure.kind) {
    case 'api_error': {
      const { status, error } = failure;
      if (status === 403 && error.error.code === 'INTERNAL_KEY_REQUIRED') {
        return routeRefusal('SERVICE_UNAVAILABLE', 503);
      }
      if (status < 400 || status > 599) {
        return routeRefusal('SERVICE_UNAVAILABLE', 502);
      }
      return answer(
        copyApiError(error),
        status,
        status === 429 ? failure.retryAfterSeconds : undefined,
      );
    }
    case 'invalid_response':
      return routeRefusal('SERVICE_UNAVAILABLE', 502);
    case 'network':
      return routeRefusal('SERVICE_UNAVAILABLE', 503);
    case 'timeout':
      return routeRefusal('SERVICE_UNAVAILABLE', 504);
  }
}

/** The API's answer for the browser: 200 with the data, or the failure mapped by `failureAnswer`. */
export function routeAnswerFrom<T>(result: ApiResult<T>): Response {
  return result.ok ? answer(result.data, 200) : failureAnswer(result.failure);
}
