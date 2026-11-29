# 0021: Password reset API: three routes on the existing auth tables

Status: proposed (2026-11-29, OTA-140 slice 1). Details the three reset rows of [ADR 0015](0015-authentication.md) ("API sketch", "Auth tokens", "Rate limits") and changes none of its routes or numbers. It makes the two decisions ADR 0015 left open (an unconfirmed account, an account without a password) and amends one sentence of [ADR 0020](0020-sign-up-and-email-verification.md) (Decision 7 below). No schema migration, no new dependency, no new variable, no new error code. API only: the web pages (`ol_reset`, the 303) and onboarding are later slices.

Built so far: 1a (`AuthEmailDispatcher`, the `password_reset` mail kind and its dev template, `PASSWORD_RESET_LINK`). Planned as four PRs (see Slices).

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
| P1 | 0 enumeration oracles on request: 1 status (202), 1 body (`{}`), the same headers for a known, unknown, pending, stale address and for a closed sender. 0 argon2 work on that route. The known branch writes (1 token upsert under the user's row lock) where the unknown one only reads: a timing difference measurable in aggregate, accepted as for resend; the budget (OTA-225) counts the requested address in both branches, so it adds no second difference. The mail leaves after the answer is written. |
| P2 | A token is spent at most once: N confirms at the same time with one token give at most one 204 and the rest 400 `AUTH_TOKEN_INVALID` or 429 (`TOO_MANY_REQUESTS`, `AUTH_BUSY`), none a 500; with the 204, `session_epoch` rises by exactly 1 and the stored hash is the winner's. At most 1 live reset token per account; a token lives 3,600,000 ms and is dead at exactly `created_at` + 1 h. |
| P3 | Revocation takes 0 s: the first `GET /me` after the 204 with any earlier session of that member is 401. No session is issued by any of the three routes. |
| P4 | Bounded abuse: 10 requests per IP per hour (IPv6: per /64, plus 30 per /48 per hour); 10 checks and confirms together per IP per 15 min. A caller without a live token causes 0 argon2 hashes: a refused or dead-token call costs at most 1 counter upsert and 1 indexed read. |
| P5 | Cost: 0 migrations, 0 dependencies, 0 variables. Confirm runs exactly 1 argon2 hash, outside any transaction, and at most 4 statements inside one. Each PR stays near 400 changed lines. |

**Consistency vs availability: consistency.** A token accepted twice or a session that survives a reset is a security bug, so confirm is one READ COMMITTED transaction and nothing is cached. Price: with Postgres down all three routes answer 503. The mail is the one best-effort part: no outbox, no retry; a member who gets no mail asks again.

### Core entities

`User`, `AuthToken` (purpose `PASSWORD_RESET`), `Session`, `AuthRateLimit`: all existing. New names in code: `PasswordResetService`, `PasswordResetController`, `AuthEmailDispatcher`, the `AuthEmail` kind `password_reset`.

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
  A->>D: tx: lock the user by email, upsert its PASSWORD_RESET token (now + 1 h)
  A-->>W: 202 {}
  A-)M: password_reset mail (after the answer, never awaited)
  W->>A: POST /auth/password-reset/check {token}
  A->>D: count the IP (10 per 15 min, shared), read the token by SHA-256
  A-->>W: 204 or 400
  W->>A: POST /auth/password-reset/confirm {token, newPassword}
  A->>D: count the IP (same counter), read the token (dead: 400, no hash)
  A->>A: one argon2id hash in a HashSlot
  A->>D: tx: user (hash, verified) -> token (used_at) -> epoch + 1, sessions deleted
  A-->>W: 204 (no session)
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

1. **Request.** Order, never reordered: guard; DTO; count the IP under `password-reset-request`; if `canSend()` is false answer 202 and write nothing; one `Clock.now()`; `normaliseIdentifier`; draw the token in every branch (32 bytes, base64url); one transaction that locks the account by email (`FOR UPDATE`, and not stale: sign-up's own `stale(now)` predicate, exported) and upserts its token on `(user_id, purpose)` with `expires_at` = now + 1 h and `used_at` = NULL; then `dispatch` and 202. Overwriting the hash is what cancels the older link (P2: one row). The copy of `reissueVerificationToken`, with a fixed TTL instead of the account's deadline.
2. **Check.** Guard; DTO; count the IP under `password-reset-token`; one read by SHA-256 joined to the user: live means unused, unexpired at this request's `now`, purpose `PASSWORD_RESET`, user not stale. 204 or 400. No lock, no write but the counter.
3. **Confirm.** Guard; DTO; count the IP under the same `password-reset-token` key; the same read as check (dead: 400, before any hash, P4); `PasswordHasher.hash(newPassword)` outside any transaction; then one READ COMMITTED transaction:
   1. `UPDATE app_user SET password_hash, email_verified_at = COALESCE(email_verified_at, now), pending_expires_at = NULL, updated_at WHERE id AND not stale`: locks the user. 0 rows: roll back, 400.
   2. `UPDATE auth_token SET used_at = now WHERE token_hash AND user_id AND purpose AND used_at IS NULL AND expires_at > now`: the atomic consume of ADR 0015. Not exactly 1 row: throw, roll back (the password of step 1 is undone), 400.
   3. `DELETE FROM auth_token WHERE user_id AND purpose = 'EMAIL_VERIFICATION'`: a pending account's verification link (and a stranger's binding, Decision 7) dies with the reset. Same table and lock order as step 2.
   4. `sessions.revokeAll(userId, tx)`: epoch + 1, sessions deleted.

   Expiry is judged at the request's start, as verification does: a token live when the request began may be consumed after a slow hash. A loser of a race waits on the user lock, then finds the token used and rolls back.
4. **P1, no oracle.** Request never hashes and never reads the password column. The 400 for a malformed email and both 429s depend on the request alone. A closed sender gives the same 202 (not resend's 403: ADR 0015 says 202 always, and with no sender no account can exist in production). Accepted, as for resend: the known branch writes one row the unknown branch does not.
5. **P4, limits.** Two entries in `PER_IP_LIMITS`: `password-reset-request` 10 per hour, `password-reset-token` 10 per 15 min. Check and confirm share one key on purpose (ADR 0015: "confirm/check: 10 per IP per 15 min"): the one place where two routes share a counter, so the name is the resource, not a route. A normal reset uses 2 of the 10. A body the DTO refuses is not counted (validation runs before the handler, as on sign-up). `password-reset-request` also gets a /48 entry in `PER_IPV6_SITE_LIMITS`, 30 per hour, the value OTA-224 gives resend: it is a mail route with the same exposure. `password-reset-token` stays per /64: only the holder of a live token reaches the hash.
6. **Email and the budget.** The mail is `{ kind: 'password_reset', to, username, token }`, sent only through `AuthEmailDispatcher.dispatch` (after the answer, never awaited, a failure is one warning with the user id). The dev SMTP template links to `PASSWORD_RESET_LINK` (`/auth/reset?token=`, in shared types next to `EMAIL_VERIFICATION_LINK`); the web slice may rename the path. To stay consistent with a budget that does not exist yet: (a) the dispatcher is the one place auth mail is sent and the only holder of `EmailSender` (a source-scan test pins it); (b) OTA-225 adds an atomic `AuthEmailDispatcher.reserve({ purpose, address, ip })` (every counter checked and taken together, or none) that `request` calls between the IP counter and the token transaction, never after the write; a refusal happens there, so a refused mail never replaces a token, and `dispatch` only sends. The per-address count is keyed by the requested, normalised address whether or not an account exists: counting known addresses only would make the refusal an oracle. Over budget is the same 202, nothing written or sent, the old token kept, one Sentry event without the address; the purpose lets the 50-a-day reserve apply; (c) no token is written while `canSend()` is false, so each PR is inert in production and the existing "production never sends" test covers reset too.
7. **An unconfirmed account can reset, and a reset confirms the email.** A pending account (deadline not passed) and an older unverified one (no deadline) get the same mail; a successful confirm sets `email_verified_at`. A stale pending account (deadline passed, not yet cleaned up) is treated as unknown everywhere, as resend does. Why: a reset link proves the mailbox exactly as a verification link does, and the alternative is a member who mistyped the sign-up password, lost the binding cookie and gets silence from "forgot password". It keeps ADR 0020's pre-hijack gate: the hash a stranger pre-registered is never activated, it is replaced by one chosen by whoever holds the mailbox; the stranger's `bindingToken` then meets `already_verified`, which never returns a session. **This amends ADR 0020 Addendum 1e-ii**: "the pending hash is activated only by a request that proves the mailbox and the submit" still holds; a reset is a second way to confirm the email, with a new hash. What the mailbox owner keeps from a stranger's submit is the username (changed in Settings, OTA-180).
8. **An account without a password can reset: the link sets one.** No such account exists today (`password_hash` is NOT NULL, Google is OTA-179), so nothing is built. Recorded for OTA-179: the request must not filter on the password column, confirm writes the hash whatever was there, and the Google link stays. Why: the member who forgot they signed up with Google gets a working answer instead of silence, a member who lost the Google account keeps a way in, and request needs no second mail kind and no branch.

**Rejected.**
- **Silence for an unconfirmed account** (202, nothing sent). Zero lines, and a dead end the answer cannot explain, because the answer must not say the account exists. Sending the verification mail instead is no better: without the binding cookie that path asks for the password the member forgot.
- **An informational mail for a Google-only account** ("you sign in with Google"). A third mail kind, a branch in request, and no way back in for someone who lost the Google account.
- **A session from confirm** (sign in at once). ADR 0015: sign-in and the verifying transition stay the only issuers.
- **Separate counters for check and confirm.** 20 token calls per 15 min where ADR 0015 says 10.
- **Several live tokens per account.** Needs a migration (the unique index) and breaks "only the newest link works".

**Too simple?**
- **No email budget** (gate, below). Until OTA-225, one IP can have 10 reset mails an hour sent to any member (19 across a window boundary; 30 per /48), and each request kills that member's previous link. Production is closed, so this is a gate, not a live risk: no real `EmailSender` before the budget covers `password_reset`.
- **No "your password was changed" mail** (gate b, below).
- **A reset does not clear the sign-in identifier ceiling** (30 per hour, ADR 0015 "Lockout trade-off"). A member locked out by an attacker resets, gets no session, and may wait up to an hour to sign in. Possible fix: delete the two `sign-in`/`identifier` counters in the confirm transaction. Not built; needs its own review.
- **A failed send leaves no working link**: the old token is already replaced. The member asks again (10 per hour).
- **The token in a link's query string** (gate a, below).

**Hard gates before any real sender (OTA-178).** Slices 1b to 1d stay inert while the sender is closed; each item below blocks configuring a real `EmailSender`, alongside the budget (OTA-225):
- **(a) The token in the link.** A reset token alone sets a password, and a query string can reach Vercel's request log, the referrer and proxies (ADR 0015 Addendum 1f-vi). Decide fragment or query with the Vercel log checked on beta; until then treat every reset token as logged.
- **(b) A "your password was changed" mail** after every confirm. Without it, someone who reads the mailbox takes the account silently and every session is revoked with no warning. A fourth mail kind with budget room.
- **(c) A silent per-account cooldown on request**, read from the existing row's `created_at` (no migration): within the window, the same 202 and nothing written or sent, so the live link survives. Without it any caller kills a member's link on every request (a reset denial) and floods the inbox. Risk to record with OTA-225: an attacker can still spend an address's daily budget so the owner's own request sends nothing for up to 24 h; the cooldown bounds how fast, and keeps the last link alive.
- **(d) The username-squatting residue of Decision 7.** A stranger's pre-registration keeps its chosen username when the mailbox owner resets. Gate on a rename (OTA-180) or an onboarding username step for an account confirmed by a reset; confirm already deletes the `EMAIL_VERIFICATION` token (step 3.3), so the stranger's link and binding die with the reset.
- **(e) The console sender prints reset tokens.** Dev and test only (`emailSenderFor` allowlist; production is closed); a real adapter must never log a token or a link.
- **Hash slots are shared with sign-in.** A flood of sign-ins can answer `AUTH_BUSY` to a confirm; the token is not spent and the member retries.

**Too complicated?**
- The dispatcher extraction is a refactor PR before any route. It is the one part that solves a problem of the next ticket (OTA-225) as much as this one; option B is the fallback if it is refused.
- `check` duplicates what confirm would answer. Kept: the design shows "This link doesn't work anymore" before the member types a password, and it costs one method on a shared read.
- The read before the hash in confirm looks redundant with the consume. It is P4: without it, any caller makes the API run a 19 MiB hash 10 times per 15 min per /64.
- Left out on purpose: a per-address cooldown on request (the budget's job), a dummy write to equalise the unknown branch, a response guard in shared types (the web slice), a change to the cleanup.

## Consequences

- **Slices.** One PR cannot hold this: comparable routes took 690 to 1,838 lines. Four PRs, each inert in production (the sender is closed, so no token exists):
  - **1a groundwork** (built: about 545 changed lines, most of them tests): `AuthEmailDispatcher` moved out of `SignUpService` with its tests, the `password_reset` mail kind, its dev SMTP template, `PASSWORD_RESET_LINK`. No route.
  - **1b request** (about 400): service, controller, DTO, limits (with the /48 entry), integration tests.
  - **1c check** (about 170): the shared token read, the route, the `password-reset-token` limit, tests (1 h with a stepping clock, older token cancelled, not consumed).
  - **1d confirm** (about 390): the transaction, the DTO, tests (concurrent confirms, sessions refused, unconfirmed account), ADR 0015 "Learnings".
- PR #159 (OTA-224) edits `PER_IPV6_SITE_LIMITS`, its pinned test and two integration specs that call `signUps.settle()`. Whichever merges second rebases: a table conflict in 1b, and in 1a any new `settle()` call moves to the dispatcher (typecheck catches it).
- OTA-225 must cover the reset request: refuse before the token is replaced, purpose-aware reserve.
- OTA-179 inherits Decision 8; the web slice inherits the contract above plus: never retry request by itself (each call kills the previous link), never retry `AUTH_BUSY`, copy chosen per route.
- A reset now confirms an email (Decision 7): `.claude/rules/api.md` and ADR 0020 readers must know there are two ways to become verified.

## Learnings

(Filled in when OTA-140 ships.)
