import {
  ANIME_LIST_KINDS,
  ANIME_LIST_MAX_LIMIT,
  ANIME_STATUSES,
  CANONICAL_SLUG_PATTERN,
  type AnimeFranchiseView,
  type AnimeListCardPage,
} from './anime';
import {
  USERNAME_PATTERN,
  type ChangePasswordResponse,
  type EmailVerificationConfirmResponse,
  type EmailVerificationResendResponse,
  type MeResponse,
  type SignInResponse,
  type SignUpResponse,
} from './auth';

export const APP_NAME = 'OtakuLeague';

/** Every ApiErrorCode, at runtime, so isApiError can check the code. */
export const API_ERROR_CODES = [
  'VALIDATION_FAILED',
  'MALFORMED_REQUEST',
  'BAD_REQUEST',
  'NOT_FOUND',
  'ANIME_NOT_FOUND',
  'PROFILE_NOT_FOUND',
  'PAYLOAD_TOO_LARGE',
  'INTERNAL_KEY_REQUIRED',
  'UNAUTHORIZED',
  'AUTH_BUSY',
  'INVALID_CREDENTIALS',
  'WRONG_PASSWORD',
  'USERNAME_TAKEN',
  'SIGN_UP_CLOSED',
  'AUTH_TOKEN_INVALID',
  'TOO_MANY_REQUESTS',
  'CLIENT_ERROR',
  'SERVICE_UNAVAILABLE',
  'ANIME_SOURCES_UNAVAILABLE',
  'ANIME_IMPORT_LIMIT_REACHED',
  'ANIME_IMPORT_VISITOR_LIMIT_REACHED',
  'ANIME_LIST_VISITOR_LIMIT_REACHED',
  'ANIME_SEARCH_VISITOR_LIMIT_REACHED',
  'ANIME_SEARCH_BUSY',
  'ANIME_LIST_FETCH_LIMIT_REACHED',
  'INTERNAL_ERROR',
] as const;

/** Stable, machine-readable error codes. Clients branch on these, never on messages. */
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** One rejected input field. `field` is a dotted path for nested values. */
export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

/** Body of every error response, except the 503 from GET /health. Only validation errors carry details. */
export interface ApiError {
  readonly error:
    | {
        readonly code: 'VALIDATION_FAILED';
        readonly message: string;
        readonly details: readonly ValidationIssue[];
      }
    | {
        readonly code: Exclude<ApiErrorCode, 'VALIDATION_FAILED'>;
        readonly message: string;
      };
}

export type HealthResponse =
  | { readonly status: 'ok'; readonly checks: { readonly database: 'up' } }
  | {
      readonly status: 'error';
      readonly checks: { readonly database: 'down' };
    };

// Runtime guards for clients: TypeScript types vanish at runtime, and no schema
// library is shared (ADR 0002), so response bodies are checked by hand (ADR 0003).

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return API_ERROR_CODES.some((code) => code === value);
}

function isValidationIssue(value: unknown): value is ValidationIssue {
  return (
    isRecord(value) &&
    typeof value.field === 'string' &&
    typeof value.message === 'string'
  );
}

/** True when `value` is an error envelope with a known code; `details` is required on VALIDATION_FAILED and absent otherwise. */
export function isApiError(value: unknown): value is ApiError {
  if (!isRecord(value) || !isRecord(value.error)) {
    return false;
  }
  const { code, message, details } = value.error;
  if (!isApiErrorCode(code) || typeof message !== 'string') {
    return false;
  }
  if (code === 'VALIDATION_FAILED') {
    return Array.isArray(details) && details.every(isValidationIssue);
  }
  return details === undefined;
}

/** True when `value` is a GET /health body, with a status that matches the database check. */
export function isHealthResponse(value: unknown): value is HealthResponse {
  if (!isRecord(value) || !isRecord(value.checks)) {
    return false;
  }
  const { database } = value.checks;
  return (
    (value.status === 'ok' && database === 'up') ||
    (value.status === 'error' && database === 'down')
  );
}

/** What the web writes into the session cookie: 43 base64url characters, nothing a header could split on. */
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * True when `value` could be a session token: the web checks a cookie with it before sending it as
 * a Bearer. A boolean, not a type guard: a refused string is still a string.
 */
export function isSessionToken(value: unknown): boolean {
  return typeof value === 'string' && SESSION_TOKEN_PATTERN.test(value);
}

/** True when `value` is a POST /auth/sign-in body: a token that fits a cookie, an exact ISO expiry. */
export function isSignInResponse(value: unknown): value is SignInResponse {
  return (
    isRecord(value) &&
    isSessionToken(value.sessionToken) &&
    typeof value.expiresAt === 'string' &&
    isIsoInstant(value.expiresAt)
  );
}

/** True when `value` is a POST /me/password 200 body: the sign-in shape, checked the same way. */
export function isChangePasswordResponse(
  value: unknown,
): value is ChangePasswordResponse {
  return isSignInResponse(value);
}

/**
 * True when `value` is a POST /auth/sign-up 202 body (ADR 0015 Addendum 1f-v): an own `bindingToken`
 * shaped like a session token (43 base64url characters, safe in a cookie). Other keys are ignored,
 * as `isSignInResponse` does, so an additive API change never breaks sign-up.
 */
export function isSignUpResponse(value: unknown): value is SignUpResponse {
  return (
    isRecord(value) &&
    Object.hasOwn(value, 'bindingToken') &&
    isSessionToken(value.bindingToken)
  );
}

/**
 * True when `value` is a GET /me body: a non-empty id and a username sign-up could have accepted,
 * so the header never renders a name the API should not hold.
 */
export function isMeResponse(value: unknown): value is MeResponse {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id !== '' &&
    typeof value.username === 'string' &&
    USERNAME_PATTERN.test(value.username)
  );
}

/** Exactly what `Date.toISOString()` writes, as the API sends it; '2026' or a bare date is not one. */
function isIsoInstant(value: string): boolean {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

/**
 * True when `value` is a POST /auth/email-verification/confirm body (ADR 0020). A `session` key is
 * accepted on `verified` only, so the web never sets a cookie from any other outcome.
 */
export function isEmailVerificationConfirmResponse(
  value: unknown,
): value is EmailVerificationConfirmResponse {
  if (!isRecord(value)) return false;
  switch (value.outcome) {
    case 'verified':
      return value.session === null || isSignInResponse(value.session);
    case 'already_verified':
    case 'confirmation_required':
      return !('session' in value);
    default:
      return false;
  }
}

/**
 * True when `value` is a POST /auth/email-verification/resend 202 body (ADR 0015 Addendum 1f-vii
 * decision 5): any object, other keys ignored as `isSignInResponse` does. The web reads nothing in it.
 */
export function isEmailVerificationResendResponse(
  value: unknown,
): value is EmailVerificationResendResponse {
  // The predicate is wider than the type: it accepts extra keys, and nothing reads the body.
  return isRecord(value);
}

const FRANCHISE_STATES: readonly unknown[] = [
  'complete',
  'walking',
  'partial',
  'truncated',
  'unavailable',
];

/** The `imported` flag of an older API is absent: accepted, read as false (ADR 0018). */
function isAbsentOrBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

/** The id, slug and imported flag every franchise entry links with (ADR 0008, 0018). */
function isFranchiseEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isInteger(value.anilistId) &&
    (value.slug === null || typeof value.slug === 'string') &&
    isAbsentOrBoolean(value.imported)
  );
}

/** The main-line fields the season selector reads; the rest is display data. */
function isFranchiseSeason(value: unknown): boolean {
  if (!isFranchiseEntry(value) || !isRecord(value)) return false;
  const { label, isCurrent, status, startDate } = value;
  return (
    typeof label === 'string' &&
    typeof isCurrent === 'boolean' &&
    (status === null || ANIME_STATUSES.some((known) => known === status)) &&
    (startDate === null ||
      (isRecord(startDate) && Number.isInteger(startDate.year)))
  );
}

/** A related group: its entries link like main-line entries do (ADR 0018). */
function isFranchiseRelatedGroup(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    value.entries.every(isFranchiseEntry)
  );
}

/** True when `value` is a GET /anime/slugs/:slug/franchise body (ADR 0008). */
export function isAnimeFranchise(value: unknown): value is AnimeFranchiseView {
  return (
    isRecord(value) &&
    FRANCHISE_STATES.includes(value.state) &&
    Array.isArray(value.mainLine) &&
    value.mainLine.every(isFranchiseSeason) &&
    Array.isArray(value.related) &&
    value.related.every(isFranchiseRelatedGroup)
  );
}

function isStringOrNull(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

/** An AnimeListCard: a positive id and a well-formed slug, since both end up in a link. */
function isListCard(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.anilistId) &&
    Number(value.anilistId) > 0 &&
    (value.slug === null ||
      (typeof value.slug === 'string' &&
        CANONICAL_SLUG_PATTERN.test(value.slug))) &&
    isAbsentOrBoolean(value.imported) &&
    isStringOrNull(value.titleEnglish) &&
    isStringOrNull(value.titleRomaji) &&
    isStringOrNull(value.coverImageUrl)
  );
}

/** True when `value` is a GET /anime/lists/:kind body, card fields only (ADR 0016). */
export function isAnimeListPage(value: unknown): value is AnimeListCardPage {
  return (
    isRecord(value) &&
    ANIME_LIST_KINDS.some((kind) => kind === value.kind) &&
    Array.isArray(value.entries) &&
    value.entries.length <= ANIME_LIST_MAX_LIMIT &&
    value.entries.every(isListCard) &&
    isStringOrNull(value.nextCursor)
  );
}

export {
  PRIVATE_DATA_COLLECTION,
  redactText,
  redactValue,
  scrubBreadcrumb,
  scrubErrorEvent,
} from './redaction';
export * from './anime';
export * from './xp';
export * from './profile';
export {
  EMAIL_VERIFICATION_LINK,
  IDENTIFIER_MAX,
  meetsSignUpPasswordRule,
  PASSWORD_MIN,
  PASSWORD_RAW_MAX,
  PASSWORD_RESET_LINK,
  signUpPasswordRules,
  USERNAME_PATTERN,
} from './auth';
export type {
  ChangePasswordRequest,
  ChangePasswordResponse,
  EmailVerificationConfirmRequest,
  EmailVerificationConfirmResponse,
  EmailVerificationResendRequest,
  EmailVerificationResendResponse,
  MeResponse,
  PasswordResetCheckRequest,
  PasswordResetConfirmRequest,
  SignInRequest,
  SignInResponse,
  SignUpPasswordRules,
  SignUpRequest,
  SignUpResponse,
  UsernameAvailabilityResponse,
} from './auth';
