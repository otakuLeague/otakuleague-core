/**
 * Longest identifier as typed, in UTF-16 code units (what `@MaxLength` counts), checked on the
 * raw input before normaliseIdentifier. 254 is the longest email address (RFC 5321 path limit).
 * The API's DTOs and the web's sign-in form both use it (ADR 0015).
 */
export const IDENTIFIER_MAX = 254;

/**
 * Raw password UTF-16 units accepted before NFC runs: NFC on a long run of combining marks is slow
 * (1.7 s measured on 96 KB) and runs before the rate limiter, so a longer string is refused unread.
 * 8 × the API's `PASSWORD_MAX` (128 code points after NFC): NFC never folds 8 units into one.
 */
export const PASSWORD_RAW_MAX = 1024;

/** Shortest sign-up password, in Unicode code points after NFC (parity; ADR 0015 Addendum v3b). */
export const PASSWORD_MIN = 8;

/** A digit, punctuation or symbol (an emoji included); a letter, a mark or a space is not one. */
const DIGIT_OR_SYMBOL = /[\p{N}\p{P}\p{S}]/u;

/** Sign-up's two password rules, apart: the web ticks each one, the API needs both. */
export interface SignUpPasswordRules {
  readonly longEnough: boolean;
  readonly hasDigitOrSymbol: boolean;
}

/**
 * Judged on the NFC form (the API's `normalisePassword`): at least PASSWORD_MIN code points, and
 * at least one a digit or symbol. The upper bound and the common-password list stay the API's.
 */
export function signUpPasswordRules(password: string): SignUpPasswordRules {
  const normalised = password.normalize('NFC');
  return {
    longEnough: [...normalised].length >= PASSWORD_MIN,
    hasDigitOrSymbol: DIGIT_OR_SYMBOL.test(normalised),
  };
}

/** Sign-up's password rule (parity): both rules met. The API's DTO and the web's gate use it. */
export function meetsSignUpPasswordRule(password: string): boolean {
  const { longEnough, hasDigitOrSymbol } = signUpPasswordRules(password);
  return longEnough && hasDigitOrSymbol;
}

/**
 * Parity (PARITY.md): 3 to 20 ASCII letters, digits or "_". Never "@", which sign-in reads as an
 * email, and nothing the API's identifier normalisation could change but the letter case. The API's
 * sign-up and availability DTOs check it; the web checks `GET /me` with it (`isMeResponse`).
 */
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;

/** GET /me body: the member the session belongs to (ADR 0015). Never cached (`no-store`). */
export interface MeResponse {
  readonly id: string;
  readonly username: string;
}

/** POST /auth/sign-in body (ADR 0015). Sent only by the web server, with X-Client-Ip. */
export interface SignInRequest {
  /** Email address or username, any letter case; at most 254 characters. */
  readonly identifier: string;
  /** At most 128 characters (code points after NFC). */
  readonly password: string;
}

/** POST /auth/sign-up body (ADR 0020). Sent only by the web server, with X-Client-Ip. */
export interface SignUpRequest {
  /** 3 to 20 of A-Z, a-z, 0-9 and "_"; kept as typed, unique in any letter case. */
  readonly username: string;
  /** At most 254 characters; stored and mailed trimmed and lower-cased. */
  readonly email: string;
  /** 8 to 128 characters (code points after NFC), at least one a digit or symbol. */
  readonly password: string;
}

/** POST /auth/sign-up 202 body: the same for a new, a pending and a registered email. Never cached. */
export interface SignUpResponse {
  /** 43 base64url characters; the web keeps it in `ol_signup` for the one-click confirmation. */
  readonly bindingToken: string;
}

/** POST /auth/sign-in 200 body. Never cached (`no-store`); the token goes only into the session cookie. */
export interface SignInResponse {
  /** 43 base64url characters, sent back as `Authorization: Bearer <token>`. */
  readonly sessionToken: string;
  /** ISO 8601 (UTC): 30 days from now, renewed while in use (ADR 0015). */
  readonly expiresAt: string;
}

/**
 * The mailed confirmation link, written once (ADR 0015 Addendum 1f-vi): the email builds
 * `<WEB_PUBLIC_URL><path>?<tokenParam>=<token>` from it (`tokenIn: 'query'`), and the web serves
 * `path` as a GET route handler, which needs the token on the server. The parameter stays `token`,
 * a name the redaction pattern masks in any text.
 */
export const EMAIL_VERIFICATION_LINK = {
  path: '/auth/verify',
  tokenParam: 'token',
  tokenIn: 'query',
} as const;

/**
 * The mailed password-reset link (ADR 0021 Decision 6): the email builds
 * `<WEB_PUBLIC_URL><path>#<tokenParam>=<token>` from it (`tokenIn: 'fragment'`). A browser never
 * sends a fragment, so the token, which alone sets a new password, stays out of every server log,
 * `Referer` and proxy. The web app's boot gate (`captureResetLinkFragment`, ADR 0021 Addendum 1h)
 * strips it before the router or the browser Sentry SDK read the address bar (the shared scrubbers
 * cut it too); the browser's own history may keep it. `path` is fixed (Addendum 1h D1).
 */
export const PASSWORD_RESET_LINK = {
  path: '/auth/reset',
  tokenParam: 'token',
  tokenIn: 'fragment',
} as const;

/**
 * POST /auth/password-reset/check body (ADR 0021). Sent only by the web server. The answer is a
 * bodiless 204 when the token is live, so there is no response type.
 */
export interface PasswordResetCheckRequest {
  /** The token from the reset link, as the link carried it; at most 128 characters. */
  readonly token: string;
}

/**
 * POST /auth/password-reset/confirm body (ADR 0021 Decision 3, Addendum 1k): exactly these two
 * keys, sent only by the web server. The answer is a bodiless 204 (no session), so there is no
 * response type.
 */
export interface PasswordResetConfirmRequest extends PasswordResetCheckRequest {
  /** As typed, at most `PASSWORD_RAW_MAX` UTF-16 units; the API applies sign-up's rules. */
  readonly newPassword: string;
}

/**
 * POST /me/password body (ADR 0015 Addendum Settings, Decision 5): exactly these two keys, sent
 * only by the web server. The member comes from the session, never from the body.
 */
export interface ChangePasswordRequest {
  /** As typed, at most `PASSWORD_RAW_MAX` UTF-16 units; checked against the stored hash. */
  readonly currentPassword: string;
  /** As typed, at most `PASSWORD_RAW_MAX` UTF-16 units; the API applies sign-up's rules. */
  readonly newPassword: string;
}

/** POST /me/password 200 body: the one new session; every other one of the member has ended. */
export type ChangePasswordResponse = SignInResponse;

/** POST /auth/email-verification/confirm body (ADR 0020 Addendum 1e-ii). Sent only by the web server. */
export interface EmailVerificationConfirmRequest {
  /** The emailed token, as the link carried it; at most 128 characters. */
  readonly token: string;
  /** From `ol_signup`, when this browser signed up: the one-click path, which gives a session. */
  readonly bindingToken?: string;
  /** The sign-up password, typed on another browser after `confirmation_required`. */
  readonly password?: string;
}

/**
 * POST /auth/email-verification/confirm 200 body. Never cached (`no-store`). `session` is set only
 * when the binding matched; `already_verified` never carries one.
 */
export type EmailVerificationConfirmResponse =
  | { readonly outcome: 'verified'; readonly session: SignInResponse | null }
  | { readonly outcome: 'already_verified' }
  | { readonly outcome: 'confirmation_required' };

/** POST /auth/email-verification/resend body (ADR 0020 Addendum 1e-ii-b). Sent only by the web server. */
export interface EmailVerificationResendRequest {
  /** At most 254 characters; matched trimmed and lower-cased, like sign-up's. */
  readonly email: string;
}

/**
 * POST /auth/email-verification/resend 202 body: always `{}`, whatever the address, so it never
 * says whether a mail left. An empty object, not an empty body (ADR 0003). Never cached.
 */
export type EmailVerificationResendResponse = Readonly<Record<string, never>>;

/**
 * GET /users/availability?username= 200 body (ADR 0020 Addendum 1e-iii). Sent only to the web
 * server. `false` for a taken, held or reserved name alike, never says which; `true` is a hint,
 * not a reservation: sign-up can still answer 409. Never cached (`no-store`).
 */
export interface UsernameAvailabilityResponse {
  readonly available: boolean;
}
