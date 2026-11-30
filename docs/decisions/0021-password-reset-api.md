# 0021: Password reset API: three routes on the existing auth tables

Status: proposed (2026-11-29, OTA-140 slice 1). Details the three reset rows of [ADR 0015](0015-authentication.md) ("API sketch", "Auth tokens", "Rate limits") and changes none of its routes or numbers. It makes the two decisions ADR 0015 left open (an unconfirmed account, an account without a password) and will amend one sentence of [ADR 0020](0020-sign-up-and-email-verification.md) (Decision 7 below) once Decision 7's gate lifts; Decision 7 now says ADR 0020 is not amended yet. No schema migration, no new dependency, no new variable, no new error code. API only: the web pages and onboarding are later slices.

Amended 2026-11-29 (Farouk's decisions on OTA-140, with the security verdict on the gates): Decision 7 stays but waits for a username step, and until then an unconfirmed account is treated as unknown; the reset token travels in the URL fragment, not the query; the reset mail carries no username; the email budget is decided inside the token transaction; the gates before a real sender are rewritten (see "Hard gates"). The fragment also amends one row of ADR 0015 ("State-changing GETs": the reset link's GET no longer sets `ol_reset`, because the server never sees the token; the web slice says what does).

Built so far: 1a (`AuthEmailDispatcher`, the `password_reset` mail kind and its dev template, `PASSWORD_RESET_LINK` in its first, query-string form); 1b (`POST /auth/password-reset/request`, its two limit entries, the reset mail without `username`); 1c (`POST /auth/password-reset/check`, the `password-reset-token` limit, the shared live-token read); 1d (`POST /auth/password-reset/confirm`, Decision 3); 1e (`PASSWORD_RESET_LINK` and `tokenLink` in fragment form, the Sentry scrubbing tests: gate a, API half); 1f (the 15 min request cooldown, gate c); 1g (the `password_changed` mail after every confirm the API saw commit, limits in "Too simple?"; gate b). Planned as seven PRs (see Slices).

## Context

A member who forgot the password has no way in: sign-in has one failure code and no session exists without the password. ADR 0015 fixed the contract (routes, token, limits, one transaction). This record fixes what it left open and the order of the work inside each route.

What exists and is reused as it is:
- `auth_token`: one row per `(user_id, purpose)` (unique index, ADR 0020 Addendum 1e-ii-b), the purpose enum already has `PASSWORD_RESET`, `binding_hash` is refused for it by a CHECK. `AuthCleanupService.removeExpiredTokens` deletes by `expires_at`, whatever the purpose.
- `SessionService.revokeAll(userId, tx)`: written for this ticket (ADR 0015 Addendum OTA-205), READ COMMITTED only.
- `AuthRateLimiter` and `perIpHits`, `CredentialGuard` (`web` caller plus a valid `X-Client-Ip`), `PasswordHasher.hash` behind `HashSlots` (2 running, 8 waiting, then 429 `AUTH_BUSY`), `hashAuthToken`, `AUTH_TOKEN_BYTES`, sign-up's password validators, `EmailSender`.

What does not exist:
- **The email budget** (ADR 0015 "Email budget": 5 per address and 20 per IP per 24 h, 50 a day kept for resets). OTA-225 (Backlog) builds it and says it must refuse before a token is replaced. Until then the production sender is `ClosedEmailSender` (`emailSenderFor`), so no mail leaves production.
- **A shared way to send auth mail.** `dispatch` is a private method of `SignUpService`. ADR 0020 Addendum 1e-ii-b postponed a dispatcher class "until password reset, OTA-140, becomes the third sender".

Constraints: PRs near 400 changed lines with tests; Railway deploys every merge, so each PR must be inert or complete in production; the cloud run has no `crypto.argon2` (Node 22), so integration tests replace `Argon2id` with a fake, as `email-verification.integration.spec.ts` does.

### Requirements

Functional. A visitor should be able to:
1. Ask for a reset link by email and get one answer that never says whether the address has an account.
2. Open the link and learn at once whether it still works, without spending it (the web shows the form or "This link doesn't work anymore").
3. Set a new password with a live link; every device is signed out and the member signs in with the new password.

Non-functional, with numbers:

| # | Requirement |
|---|---|
| P1 | 0 enumeration oracles on request: 1 status (202), 1 body (`{}`), the same headers for a known, unknown, pending, stale address and for a closed sender. 0 argon2 work on that route. The known branch writes (1 token upsert under the user's row lock) where the unknown one only reads: a timing difference measurable in aggregate, accepted as for resend. The budget (OTA-225) will add its counter writes to that same branch (Decision 6): the difference grows by a few statements and stays of the same kind; a refusal by the budget or the cooldown is the same 202. The mail leaves after the answer is written. Parallel requests for one confirmed address queue on the user row lock while an unknown address does not, so one IP's burst (10, or 30 per /48) can widen the known-branch timing gap. Re-checked in 1f (security review): a cooled request writes no row but is still a writing transaction (its `FOR UPDATE` costs one WAL flush at commit), and parallel requests for one member queue on that row lock while unknown ones do not, so within a burst a cooled known account is measurably slower (localhost, 30 parallel requests: 16.4 ms spread against 2.4 ms for unknown addresses). Accepted while the sender is closed: production returns at `canSend()` false before any read. Hard gate (e) takes the lock out of the cooled branch before a real sender. |
| P2 | A token is spent at most once: N confirms at the same time with one token give at most one 204 and the rest 400 `AUTH_TOKEN_INVALID` or 429 (`TOO_MANY_REQUESTS`, `AUTH_BUSY`), none a 500; with the 204, `session_epoch` rises by exactly 1 and the stored hash is the winner's. At most 1 live reset token per account; a token lives 3,600,000 ms and is dead at exactly `created_at` + 1 h. |
| P3 | Revocation takes 0 s: the first `GET /me` after the 204 with any earlier session of that member is 401. No session is issued by any of the three routes. |
| P4 | Bounded abuse: 10 requests per IP per hour (IPv6: per /64, plus 30 per /48 per hour); 10 checks and confirms together per IP per 15 min. A caller without a live token causes 0 argon2 hashes: a refused or dead-token call costs at most 1 counter upsert and 1 indexed read. |
| P5 | Cost: 0 migrations, 0 dependencies, 0 variables. Confirm runs exactly 1 argon2 hash, outside any transaction, and at most 4 statements inside one. Each PR stays near 400 changed lines. |

**Consistency vs availability: consistency.** A token accepted twice or a session that survives a reset is a security bug, so confirm is one READ COMMITTED transaction and nothing is cached. Price: with Postgres down all three routes answer 503. The mail is the one best-effort part: no outbox, no retry; a member who gets no mail asks again.

### Core entities

`User`, `AuthToken` (purpose `PASSWORD_RESET`), `Session`, `AuthRateLimit`: all existing. New names in code: `PasswordResetService`, `PasswordResetController`, `AuthEmailDispatcher`, the `AuthEmail` kinds `password_reset` and `password_changed`.

### API

All three: `CredentialGuard`, `Cache-Control: no-store`, 403 `INTERNAL_KEY_REQUIRED`, 400 `BAD_REQUEST` without a valid `X-Client-Ip`, 400 `VALIDATION_FAILED`, 429 `TOO_MANY_REQUESTS` with `Retry-After`, 503.

| Route | Body | Answer |
|---|---|---|
| `POST /auth/password-reset/request` | `email` (sign-up's `EmailAddress` rule) | 202 `{}` always |
| `POST /auth/password-reset/check` | `token` (at most 128 characters, no pattern) | 204, or 400 `AUTH_TOKEN_INVALID` (unknown, malformed, used, expired or replaced: one message) |
| `POST /auth/password-reset/confirm` | `token`, `newPassword` (sign-up's three validators) | 204, or 400 `AUTH_TOKEN_INVALID`, or 429 `AUTH_BUSY` (`Retry-After: 1`, nothing spent) |

A weak `newPassword` is 400 `VALIDATION_FAILED` before the token is read: it spends nothing, counts nothing and says nothing about the token. The ticket's "then 503" for a full hash queue is wrong: the code and ADR 0015 "Password" answer 429 `AUTH_BUSY`.

### Data flow

```mermaid
sequenceDiagram
  participant W as Web server
  participant A as API (PasswordResetService)
  participant D as Postgres
  participant M as EmailSender
  W->>A: POST /auth/password-reset/request {email} + key + X-Client-Ip
  A->>D: count the IP (10 per hour)
  A->>D: tx: lock the confirmed user by email, upsert its PASSWORD_RESET token (now + 1 h)
  A-->>W: 202 {}
  A-)M: password_reset mail, link /auth/reset#token= (after the answer, never awaited)
  W->>A: POST /auth/password-reset/check {token}
  A->>D: count the IP (10 per 15 min, shared), read the token by SHA-256
  A-->>W: 204 or 400
  W->>A: POST /auth/password-reset/confirm {token, newPassword}
  A->>D: count the IP (same counter), read the token (dead: 400, no hash)
  A->>A: one argon2id hash in a HashSlot
  A->>D: tx: user (hash) -> token (used_at) -> epoch + 1, sessions deleted
  A-->>W: 204 (no session)
  A-)M: password_changed mail (after COMMIT, never awaited)
```

## Options

How to send the mail and stay consistent with a budget that is not built:

| Option | Cost | Verdict |
|---|---|---|
| **A. Extract `AuthEmailDispatcher`** (`dispatch`, `settle`, the failure warning) from `SignUpService`; both services use it | A refactor PR (built: about 545 changed lines, mostly tests), no behaviour change | Chosen: it is the trigger ADR 0020 named, and OTA-225 gets one exit to count mail at |
| B. `PasswordResetService` injects `SignUpService` and calls a public `dispatch` | 1 line | Rejected: reset would depend on sign-up for an unrelated reason, and the 459-line service stays the place where mail policy lives |
| C. A second private `dispatch` in the new service | About 30 lines | Rejected: two exits, so the budget would be enforced twice or once too few |

How to make confirm atomic:

| Option | Cost | Verdict |
|---|---|---|
| **A. One transaction, three statements, locks in the house order user → token → sessions**, sessions through `SessionService.revokeAll` | 3 round trips | Chosen |
| B. One data-modifying CTE: consume the token, update the user from its `RETURNING`, delete the sessions | 1 round trip, no explicit transaction | Rejected: it locks token → user, the reverse of sign-up, resend, verification and the cleanup. A reset request for the same account (user, then token) racing it is a deadlock (40P01). It also adds a second writer of `session_epoch`, which ADR 0015 Addendum (OTA-205) forbids |

## Decision

Built simplest first. Steps 1 to 3 are the whole feature; 4 to 8 are the deep dives the requirements ask for.

1. **Request.** Order, never reordered: guard; DTO; count the IP under `password-reset-request`; if `canSend()` is false answer 202 and write nothing; one `Clock.now()`; `normaliseIdentifier`; draw the token in every branch (32 bytes, base64url); one transaction that locks the account by email (`FOR UPDATE`, confirmed only: `email_verified_at IS NOT NULL`, Decision 7's gate) and upserts its token on `(user_id, purpose)` with `expires_at` = now + 1 h and `used_at` = NULL; then `dispatch` and 202. Overwriting the hash is what cancels the older link (P2: one row). The copy of `reissueVerificationToken`, with a fixed TTL instead of the account's deadline. A stale account is unconfirmed by definition, so the gate covers it and sign-up's `stale(now)` is not exported. The cooldown (gate c, built in 1f) is a step inside this transaction, after the lock and before the upsert: one plain read of the account's unused reset token created after now − 15 min; a hit is the same 202 with nothing written or sent. The budget (Decision 6) will be one more step after it.
2. **Check.** Guard; DTO; count the IP under `password-reset-token`; one read by SHA-256 joined to the user: live means unused, unexpired at this request's `now`, purpose `PASSWORD_RESET`, user confirmed (Decision 7's gate; "not stale" once it lifts). 204 or 400. No lock, no write but the counter.
3. **Confirm.** Guard; DTO; count the IP under the same `password-reset-token` key; the same read as check (dead: 400, before any hash, P4); `PasswordHasher.hash(newPassword)` outside any transaction; then one READ COMMITTED transaction:
   1. `UPDATE app_user SET password_hash, updated_at WHERE id AND email_verified_at IS NOT NULL RETURNING email`: locks the user and returns the stored address, read under that lock, for the mail. No row (by primary key, at most one): roll back, 400.
   2. `UPDATE auth_token SET used_at = now WHERE token_hash AND user_id AND purpose AND used_at IS NULL AND expires_at > now`: the atomic consume of ADR 0015. Not exactly 1 row: throw, roll back (the password of step 1 is undone), 400.
   3. `sessions.revokeAll(userId, tx)`: epoch + 1, sessions deleted.

   After the COMMIT, never inside the transaction (1g, gate b): `dispatch({ kind: 'password_changed', to: <the returned address> }, userId)`, then 204. Never awaited, and it never asks `canSend()`: skipping on a closed sender would make a password change silent, and production stays inert anyway because request writes no token while `canSend()` is false. A rollback (400) or a database error (503) sends nothing. The transaction stays at three statements, with no new read.

   While Decision 7 is gated, confirm changes a confirmed account only and never writes `email_verified_at`: no request issues a token for an unconfirmed account, and should one exist anyway it is dead here too. When the gate lifts, step 1 becomes `email_verified_at = COALESCE(email_verified_at, now), pending_expires_at = NULL ... WHERE id AND not stale`, and a statement is added after step 2: `DELETE FROM auth_token WHERE user_id AND purpose = 'EMAIL_VERIFICATION'` (a pending account's verification link and a stranger's binding die with the reset; same table and lock order as step 2).

   Expiry is judged at the request's start, as verification does: a token live when the request began may be consumed after a slow hash. A loser of a race waits on the user lock, then finds the token used and rolls back.
4. **P1, no oracle.** Request never hashes and never reads the password column. The 400 for a malformed email and both 429s depend on the request alone. A closed sender gives the same 202 (not resend's 403: ADR 0015 says 202 always, and with no sender no account can exist in production). Accepted, as for resend: the known branch writes one row the unknown branch does not.
5. **P4, limits.** Two entries in `PER_IP_LIMITS`: `password-reset-request` 10 per hour, `password-reset-token` 10 per 15 min. Check and confirm share one key on purpose (ADR 0015: "confirm/check: 10 per IP per 15 min"): the one place where two routes share a counter, so the name is the resource, not a route. A normal reset uses 2 of the 10. A body the DTO refuses is not counted (validation runs before the handler, as on sign-up). `password-reset-request` also gets a /48 entry in `PER_IPV6_SITE_LIMITS`, 30 per hour, the value OTA-224 gives resend: it is a mail route with the same exposure. The trade-off: 30 requests from a /48 lock every other subscriber of that /48 out of reset for up to an hour. `password-reset-token` stays per /64: only the holder of a live token reaches the hash. Accepted (1c review): a /48 spreading checks over many /64s writes one counter row per /64 (each deleted by the cleanup within about 48 h); it gains nothing, since guessing a 32-byte token is not a risk at any rate. Revisited in 1d, kept per /64: a dead token never hashes, and one live token reaches at most about 10–12 hashes, since HashSlots (2 running, 8 waiting) caps it. A /48 entry would mainly let 30 calls lock a whole /48 out of reset.
6. **Email, the link and the budget.**
   - **The mail** is `{ kind: 'password_reset', to, token }`, and after a committed confirm the fourth auth kind `{ kind: 'password_changed', to }` (no token, link, username, IP or time; 1g, gate b), both sent only through `AuthEmailDispatcher.dispatch` (after the answer, never awaited, a failure is one warning with the user id). No username (2026-11-29): the mail needs none, and it was the one member-chosen string in the template.
   - **The link carries the token in the fragment** (2026-11-29): `PASSWORD_RESET_LINK` builds `<WEB_PUBLIC_URL>/auth/reset#token=<token>` (shared types; the web slice may rename the path). A browser never sends a fragment to a server, so the token stays out of Vercel's request log, the `Referer` and every proxy, where a query string goes (ADR 0015 Addendum 1f-vi). The name stays `token`, the one the redaction masks in any text. The page reads the fragment in the browser, strips it from the address bar at once and before anything else runs, then posts the token (later web slice); a mail scanner that opens the link fetches a page and spends nothing. One reporter still sees a fragment: the browser Sentry SDK (the page URL and navigation breadcrumbs). `scrubErrorEvent` and `scrubBreadcrumb` (shared types, used by both apps) already cut it; a test pins it with a reset link, in shared types and through the real browser SDK. The API never sees a link, so it needs no test. The verification link stays a query string: its token alone activates nothing without the binding or the password, and its own log check is a gate below.
   - **The budget does not exist yet.** To stay consistent with it: (a) the dispatcher is the one place auth mail is sent and the only holder of `EmailSender` (a source-scan test pins it); (b) OTA-225 decides the budget inside the token transaction (2026-11-29), after the user lock and the cooldown, before the upsert: a per-address and a global count that move in the same commit as the token, so exactly when a mail is handed to the sender. An unknown or unconfirmed address, a cooled-down request and a closed kind move nothing. Over budget is the same 202, nothing written or sent, the old token kept, one Sentry event without the address. This replaces the first plan (a `reserve` before the transaction, keyed by the requested address whether or not an account exists), which spent both counts on mail that never left and let anyone burn the global count with invented addresses. The refusal stays invisible to the caller, so it is no oracle; its price is in P1; (c) no token is written while the `password_reset` kind cannot be sent. Today that is `canSend()` (the sender is closed), so each PR is inert in production and the existing "production never sends" test covers reset too. The per-kind allowlist (gates) must answer through that same question, or a token would be written for a mail the allowlist drops. `password_changed` is the exception (1g): confirm never asks `canSend()`, so that kind's allowlist entry and its global count must be enforced inside `AuthEmailDispatcher.dispatch` or the adapter's `send`, never by a question the caller asks first.
7. **An unconfirmed account can reset, and a reset confirms the email: decided, built only once a username step exists.** A pending account (deadline not passed) and an older unverified one (no deadline) get the same mail; a successful confirm sets `email_verified_at`. A stale pending account (deadline passed, not yet cleaned up) is treated as unknown everywhere, as resend does. Why: a reset link proves the mailbox exactly as a verification link does, and the alternative is a member who mistyped the sign-up password, lost the binding cookie and gets silence from "forgot password". It keeps ADR 0020's pre-hijack gate: the hash a stranger pre-registered is never activated, it is replaced by one chosen by whoever holds the mailbox; the stranger's `bindingToken` then meets `already_verified`, which never returns a session. It will amend ADR 0020 Addendum 1e-ii ("the pending hash is activated only by a request that proves the mailbox and the submit" still holds; a reset is a second way to confirm the email, with a new hash).
   - **The gate (2026-11-29).** What the mailbox owner would keep from a stranger's submit is the username. So this waits for a rename (OTA-180) or an onboarding username step for an account confirmed by a reset.
   - **Until then** `request` treats every unconfirmed account (pending, older unverified, stale) as unknown: the same 202, nothing written or sent. Check and confirm read a token of an unconfirmed account as dead, and confirm never writes `email_verified_at` (step 3). ADR 0020 is not amended yet: verification stays the only way to become confirmed.
   - **Interim cost, accepted.** A pending member who forgot the password gets silence from "forgot password", and the answer cannot say why. The way out is to sign up again with the same address: a re-submit replaces a pending account's password and sends a new link (ADR 0020). An unverified account without a deadline has no way out; none exists in production today, where sign-up has never been open.
8. **An account without a password can reset: the link sets one.** No such account exists today (`password_hash` is NOT NULL, Google is OTA-179), so nothing is built. Recorded for OTA-179: the request must not filter on the password column, confirm writes the hash whatever was there, and the Google link stays. Why: the member who forgot they signed up with Google gets a working answer instead of silence, a member who lost the Google account keeps a way in, and request needs no second mail kind and no branch.

**Rejected.**
- **Silence for an unconfirmed account as the final design** (202, nothing sent). Zero lines, and a dead end the answer cannot explain, because the answer must not say the account exists. It is what `request` does while Decision 7 is gated, with the way out named there; it is not where the design ends. Sending the verification mail instead is no better: without the binding cookie that path asks for the password the member forgot.
- **The token in the query string** (`/auth/reset?token=`, the 1a form). It reaches the web server, so its request log, the `Referer` of the first outgoing request and any proxy on the way; a reset token alone sets a password. A bare `#<token>` was rejected too: the name `token` is what the redaction masks in free text.
- **The budget reserved before the transaction** (the first plan of Decision 6). It counts mail that never leaves.
- **An informational mail for a Google-only account** ("you sign in with Google"). A third mail kind, a branch in request, and no way back in for someone who lost the Google account.
- **A session from confirm** (sign in at once). ADR 0015: sign-in and the verifying transition stay the only issuers.
- **Separate counters for check and confirm.** 20 token calls per 15 min where ADR 0015 says 10.
- **Several live tokens per account.** Needs a migration (the unique index) and breaks "only the newest link works".
- **A transactional outbox for `password_changed`** (1g). A migration and a worker, and a table that stores addresses, for a mail whose loss costs one warning.
- **The address from `findLiveResetToken`'s join** (1g). Read outside the user lock, so it could be an address changed in between.
- **A `SELECT` of the address after the COMMIT** (1g). An extra read that can fail once the password has already changed.

**Too simple?**
- **No email budget** (gate, below). Since the cooldown (1f), one member gets at most one reset mail per 15 min whatever the IPs asking, and a request kills that member's link only once it is 15 min old or used; but one IP can still have 10 reset mails an hour sent across members (19 across a window boundary; 30 per /48). Production is closed, so this is a gate, not a live risk: no real `EmailSender` before the budget covers `password_reset`.
- **The "password changed" mail is best effort** (1g). A crash between the COMMIT and the send loses it: at most one warning, no retry (a graceful shutdown waits for it through `settle()`). A connection drop after the COMMIT answers 503 and sends no mail, although the password changed (pinned by a test). Both gaps must be closed before a real sender (gate b, below). Someone who reads the mailbox can delete it: inherent to mail. Open for OTA-225: the global count for this kind moves inside the confirm transaction, and a global refusal must not be silent.
- **An unconfirmed account gets silence** until Decision 7's gate lifts (interim cost, Decision 7).
- **`canSend()` is one answer for every mail kind.** With sign-up mail open and `password_reset` closed, `request` would write a token for a mail that never leaves. The allowlist work must make the question per kind before any sender opens (Decision 6c).
- **A reset does not clear the sign-in identifier ceiling** (30 per hour, ADR 0015 "Lockout trade-off"). A member locked out by an attacker resets, gets no session, and may wait up to an hour to sign in. Possible fix: delete the two `sign-in`/`identifier` counters in the confirm transaction. Not built; needs its own review.
- **A failed send leaves no working link**: the old token is already replaced. Since 1f it also leaves 15 min of silence: the token commits before the fire-and-forget send, so a lost mail still starts the cooldown and every retry within 15 min is swallowed. Accepted while the sender is closed; revisit with OTA-178 (a real provider's failures) and OTA-225 (the budget moves in that same commit). The web copy says to try again in 15 minutes.
- **The fragment is only half built by the API.** The link is safe from server logs the day `PASSWORD_RESET_LINK` changes; it is safe in the browser only once the page strips it (gate a, below).

**Hard gates before any real sender (OTA-178).** Rewritten 2026-11-29. Every reset slice stays inert while the sender is closed; each item below blocks configuring a real `EmailSender`.

For all auth mail:
- **The email budget** (OTA-225): per-address and global counts that move only when a mail really leaves, decided inside the token transaction (Decision 6b).
- **Nothing secret in logs**: no token, link, address or provider response body, in any log line or Sentry event. The console sender prints tokens by design and stays dev and test only (`emailSenderFor`).
- **Provider click and open tracking off.** A tracked link is rewritten to pass through the provider, which then stores the whole link, fragment included.
- **A per-kind send allowlist**, with `password_reset` closed until the reset gates below pass.
- **Provider records updated** (OTA-178).
- **The Vercel log check for the verification link**: its token is in a query string; confirm on beta what Vercel's request log keeps of it.
- **A switch-on PR that Farouk merges by hand**: no autopilot run opens a sender.

For reset mail only:
- **(a) The fragment, built and verified.** `PASSWORD_RESET_LINK` in fragment form, the page that strips it at once, and the Sentry scrubbing test (Decision 6). 1e built the link and the tests; the page remains. Until the page exists, treat a reset token opened in a browser as exposed to its history.
- **(b) A "your password was changed" mail** after every confirm (built in 1g; remaining before any real sender: the real provider's template; the global-only count in OTA-225; a failed or unsent `password_changed` raises a Sentry event with the kind and user id only, ideally after one retry; and a decision for the lost COMMIT acknowledgement (503, the password changed, no mail), for example re-reading the token's `used_at` after a transaction error and dispatching when it was consumed). Without it, someone who reads the mailbox takes the account silently and every session is revoked with no warning. A fourth mail kind; the per-address count never refuses it (a warning the budget can silence is no warning), the global count still applies.
- **(c) A 15 min cooldown per account on request, only while the existing token is unused** (built in 1f, `PASSWORD_RESET_COOLDOWN_MS`). Read from the existing row under the user lock (`used_at IS NULL` and `created_at` + 15 min > now; no migration), in its own statement: a join in the locking read would keep the snapshot from before the lock wait and miss a token a queued request just committed. The same 202, nothing written or sent and no budget count moved (the IP counter, which runs first, is still spent), so the live link survives. At exactly `created_at` + 15 min a request replaces the token. A clock stepping backwards (or a second instance whose clock lags) makes a `created_at` later than now count as cooling until now passes it: bounded by the skew, and it errs safe (the live link is kept). A used token never cools down: after a reset the member did not make, the owner can ask again at once. Without the cooldown any caller kills a member's link on every request (a reset denial) and floods the inbox. Risk to record with OTA-225: an attacker can still spend an address's daily count so the owner's own request sends nothing for up to 24 h; the cooldown bounds how fast, and keeps the last link alive.
- **(d) The username step of Decision 7.** Until a rename (OTA-180) or an onboarding username step exists, an unconfirmed account is unknown to all three routes and the reset mail carries no username.
- **(e) A lock-free pre-read on request** (P1, security review of 1f). Before the transaction, one autocommit read: the confirmed account by email, with `EXISTS` over the cooldown predicate (its unused `PASSWORD_RESET` row created after now − 15 min). No row, or cooling, is the same 202 at once with no lock taken; otherwise today's transaction runs unchanged and stays the authority (it re-checks the gate and the cooldown under the lock).
- **(f) A known-failed send does not arm the cooldown.** When a `password_reset` send fails, delete exactly that token in one autocommit statement (`WHERE token_hash = <hash> AND purpose = 'PASSWORD_RESET' AND used_at IS NULL`), so a newer or used token is never touched and the member can ask again at once. OTA-225 decides whether the budget count is given back.

Not a gate, recorded: **hash slots are shared with sign-in.** A flood of sign-ins can answer `AUTH_BUSY` to a confirm; the token is not spent and the member retries.

**Too complicated?**
- The dispatcher extraction is a refactor PR before any route. It is the one part that solves a problem of the next ticket (OTA-225) as much as this one; option B is the fallback if it is refused.
- `check` duplicates what confirm would answer. Kept: the design shows "This link doesn't work anymore" before the member types a password, and it costs one method on a shared read.
- The read before the hash in confirm looks redundant with the consume. It is P4: without it, any caller makes the API run a 19 MiB hash 10 times per 15 min per /64.
- Left out on purpose: a dummy write to equalise the unknown branch, a response guard in shared types (the web slice), a change to the cleanup.
- The cooldown and the budget both guard the same mail. Kept apart: the budget bounds what leaves in a day, the cooldown keeps the live link alive, and neither does the other's job. The cooldown is one indexed read under the user lock the request already takes.
- Seven PRs for three routes is a lot of ceremony. Accepted: each is inert or complete in production, and the three added ones (link, cooldown, "password changed" mail) are gates that can merge in any order after 1b and 1d.

## Consequences

- **Slices.** One PR cannot hold this: comparable routes took 690 to 1,838 lines. Seven PRs, each inert in production (the sender is closed, so no token exists):
  - **1a groundwork** (built: about 545 changed lines, most of them tests): `AuthEmailDispatcher` moved out of `SignUpService` with its tests, the `password_reset` mail kind, its dev SMTP template, `PASSWORD_RESET_LINK`. No route.
  - **1b request** (built: about 755 changed lines without the ADR, most of them the integration spec): service, controller, DTO, limits (with the /48 entry), integration tests; the mail kind and its template lose `username`; an unconfirmed account is unknown.
  - **1c check** (built: about 480 changed lines, most of them tests): the shared token read, the route, the `password-reset-token` limit, tests (1 h with a stepping clock, older token cancelled, not consumed, unconfirmed account dead).
  - **1d confirm** (built: about 840 changed lines without the ADRs, about 600 of them tests): `PasswordResetConfirmDto` (check's token rule by inheritance, sign-up's three password validators, now exported), `confirmReset` (check's counter and read, one hash, the three-statement transaction), tests (five parallel confirms with the hash held, sessions refused on the next request, unconfirmed account refused, the hour boundary and a hash that crosses it, weak password spends nothing, the shared limit, a database failure at the read and inside the transaction is the generic 503 with everything rolled back), ADR 0015 "Learnings". `AUTH_TOKEN_RAW_MAX` moved to `sign-up-rules.ts` beside `AUTH_TOKEN_BYTES` (no DTO imports another DTO's constant). The /48 question of Decision 5: `password-reset-token` stays per /64, since a dead token costs no hash and only the holder of a live token reaches one.
  - **1e link** (built: about 280 changed lines without the docs, about 250 of them tests; gate a, API half): `PASSWORD_RESET_LINK` and `EMAIL_VERIFICATION_LINK` carry `tokenIn` (`fragment`, `query`), and `tokenLink` switches on it (the fragment encoded with `encodeURIComponent`, since the hash setter leaves `&`, `=` and `#` raw); the scrubbing tests in shared types (request URL, navigation, fetch and XHR breadcrumbs, a query on either side, the whole event) and through the real browser SDK in jsdom (raw inputs hold the token, no envelope does). Measured: the SDK's own `urlQueryParams: false` filter keeps a fragment (it cuts the query only), so `scrubErrorEvent` and `scrubBreadcrumb` are the only cut. `beforeSend` never runs on a transaction, whose `url.full` keeps the fragment, so tests pin the exact key list of `BROWSER_SENTRY_OPTIONS` (an allowlist: any sample rate or `integrations` entry fails it), the one call site `Sentry.init(BROWSER_SENTRY_OPTIONS)` in `instrumentation-client.ts`, and `excludeTracing: true` in `next.config.ts`: browser tracing or Replay needs its own scrubbing first.
  - **1f cooldown** (built: about 440 changed lines without the docs, about 375 of them tests; gate c): one read in the request transaction between the lock and the upsert, `PASSWORD_RESET_COOLDOWN_MS`; tests at + 0, 15 min − 1 ms and exactly 15 min, a used token, an expired one at 1 h, scope (another IP, another member, a verification token), five requests queued on the user lock (five identical 202, one row, one mail), and the expired-token cleanup race in both orders on a held token row lock (no 5xx, one live token).
  - **1g "password changed" mail** (built: about 340 changed lines without the docs, about 260 of them tests; gate b): the `password_changed` kind and its dev template (no link), the user update returning the address, the dispatch after the COMMIT without `canSend()`; tests: one mail per committed confirm (replay, five parallel, `AUTH_BUSY`), none for every refusal or rollback (the revokeAll failure after the consume included), a failing sender (204, one warning with the user id only) and a sender closed since the link was mailed (the mail still handed over, its refusal one warning), a lost COMMIT acknowledgement (503, the password changed, no mail).
- 1e and 1f are separate because 1b is already at its size limit with the route alone, and neither changes what 1b answers: until 1e the dev mail linked with `?token=`, and since 1e with `#token=`, to a page that does not exist yet (the web slice); until 1f a second request replaced the token at once. 1b's "older token replaced" test steps the clock past 15 min and stays as it was; its two limit tests (10 per IP, 30 per /48, all for one account at one instant) did change: they now expect one mail and the first token kept, which also proves a cooled request still spends the IP counter.
- PR #159 (OTA-224, a draft that already conflicts with main since 1a) edits `PER_IPV6_SITE_LIMITS`, its pinned test and two integration specs that call `signUps.settle()`. Whichever merges second rebases: 1b adds its two entries last in each table, so the table merges cleanly and the conflict is the one pinned `toEqual` of `PER_IPV6_SITE_LIMITS` (keep all entries); any new `settle()` call moves to the dispatcher (typecheck catches it).
- OTA-225 must cover the reset request: decided inside the token transaction, after the cooldown, counts moved only with the token (Decision 6b); and it must never refuse the "password changed" mail by the per-address count.
- OTA-179 inherits Decision 8; the web slice inherits the contract above plus: read the token from the fragment in the browser and strip it before anything else runs, and never copy the reset URL or its hash into another URL parameter (such as `next`), a tag or a message, since percent-encoded (`%23token%3D`) it escapes `redactText` (no route handler can take it out of the URL, so ADR 0015's "the reset link only sets `ol_reset`" becomes a POST from the page), never retry request by itself (each call past the cooldown kills the previous link), and know that a repeat request within 15 min of an unused link is swallowed (the same 202, no mail): the page says to check the inbox or try again in 15 minutes, never that a mail was sent again, never auto-retry confirm (on a timeout or 5xx it tells the member to try the new password first: a retry after a lost 204 answers 400, because the token is spent), on `AUTH_BUSY` it shows the wait (`Retry-After`) instead of resubmitting, since each attempt, even a busy one, spends the `password-reset-token` counter shared with check (10 per 15 min), call check once per page load and never on a retry, re-render or prefetch (it spends the counter confirm shares), never show a 429 from check as "This link doesn't work anymore", copy chosen per route.
- A reset will confirm an email only when Decision 7's gate lifts: until then verification is the only way to become verified, and ADR 0020 and `.claude/rules/api.md` say nothing new. The lift is one predicate in each route plus the two confirm statements named in step 3, and needs its own review.

## Learnings

(Filled in when OTA-140 ships.)
- 2026-11-30 (1f): a check that must see what a transaction holding the lock just committed goes in its own statement after the `FOR UPDATE`. As a join or subquery in the locking read it keeps the snapshot from before the wait (READ COMMITTED re-reads only the locked row): a sequential test passes either way, only the five requests queued on a held lock tell them apart.
