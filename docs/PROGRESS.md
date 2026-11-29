# Progress (handoff)
Rewritten at the end of every session by `/ship` or `/wrap`. Max ~40 lines. Read this first; don't re-explore the repo.
Updated: 2026-11-29 (OTA-140 slice 1b)
## Current milestone
W5 My List, after W4 Accounts (OTA-139, Done in Linear 2026-11-29). OTA-186 (local mail, Mailpit) Done in Linear: slice 1 merged as #163.
Done: catalog list API (OTA-135, 177, 190), OTA-137 slice 1, OTA-136 Home slice 1, OTA-184 slice 1 (ADR 0017), OTA-189 A–C, OTA-139 slices 1a–1f-vii-b, OTA-186 slice 1 (#163), OTA-207 throttle for Server Action POSTs (#135, #145, #146), OTA-212 design (#158), OTA-223 verify throttle (#157), OTA-197, 199–204, earlier W3/W7 slices.
## Last session
OTA-140 slice 1b (`feat/OTA-140-b-reset-request`): `POST /auth/password-reset/request` (always 202 `{}`). Only a confirmed account gets a token (32 bytes, SHA-256 stored, 1 h) and a mail; the sender is closed, so nothing is written in production. Limits: 10 per IP per hour, 30 per IPv6 /48 per hour. ADR 0021 amended: unconfirmed = unknown until a username step; token in the URL fragment; no username in mail; budget decided inside the token transaction (OTA-225). Details in `docs/progress/OTA-140.md`.
## In progress
- OTA-140 1b in PR (draft/ready, merges when CI green). Next slices: 1c check, 1d confirm, 1e fragment link (+ Sentry fragment pin), 1f 15-min cooldown (+ two concurrency integration cases), 1g "password changed" mail.
- Autopilot drafts #159 (OTA-224), #160 (OTA-220), #161 (OTA-209): waiting for Fable code and security review (autopilot merges only with no Critical, OTA-202).
- OTA-139 follow-up vii-c: typed email on `/auth/verify/expired` and on check-email once the flash is gone. Beta checks: pre-hydration POST answers with the state and carries `Origin`; VoiceOver/NVDA read `sent`.
- OTA-213 build (error pages, design in #158); OTA-226 Minors from OTA-223; OTA-205 (High): 205-b and 205-c; OTA-214 slice B on its branch; OTA-215 web slice waits on OTA-216.
## Next 3 tasks
1. OTA-140 slice 1c, the check route. Merge-order risk with #159 (`PER_IPV6_SITE_LIMITS`, `settle()` call sites).
2. Fable code and security reviews for #159, #160, #161.
3. OTA-213 error pages build.
Later: OTA-186 slice 2 `pnpm db:seed` (branch `chore/OTA-186-b-seed`: guarded seed module, `member@` and `member2@otakuleague.test`); OTA-186 follow-ups: pin Mailpit digest, Dependabot docker-compose ecosystem, move API `WEB_PUBLIC_URL` rule into shared-types before production email links; OTA-205 205-b / 205-c; OTA-197 leftovers (Vercel firewall rule, forged `X-Forwarded-For` spoof check on a preview); OTA-136 slices 2–4; OTA-147 `/contact` (needs an email provider); OTA-207 beta gate after deploy; OTA-216 (needs-human, live AniList run, re-record OTA-215 fixtures); OTA-209 (pin image URLs); OTA-213 mascot name for Farouk; OTA-198 `claimsSlugs` gate; OTA-137 slice 2; OTA-182 slice 2b; OTA-194 (shared `currentSeason`). Launch gate: DPAs, OTA-180/181/179, contact mailbox, OTA-107.
## Blockers
- Email sender on Railway (Farouk, OTA-178: Resend and DNS). Gates are ADR 0021 "Hard gates" for all auth mail: budget OTA-225 inside the token transaction, no token/link/address in logs, provider tracking off, per-kind send allowlist with `password_reset` closed, OTA-178 provider records, Vercel log check, switch-on PR merged by Farouk by hand. Reset only: (a) fragment, (b) password-changed mail, (c) cooldown, (d) unconfirmed = unknown until a username step. Security review of 1b: Warning, open. Farouk should add `apps/api/src/auth/email-sender.ts` to `.github/autopilot-protected-paths` so the switch-on PR cannot auto-merge. Do not configure until Farouk answers.
- `WEB_PUBLIC_URL` must equal the live origin (Origin guard); /auth must never get `Referrer-Policy: no-referrer`. Farouk confirms Vercel Production is `https://beta.otakuleague.com` (Preview has none) before 1f-iii deploys; runtime-proof checkpoint 2026-11-23.
- Before 1f-iii-b deploys: a forwarded Server Action hop (`x-action-forwarded`) is refused; `x-forwarded-for` is the visitor's (also on post-redirect prefetch: API `X-Client-Ip`); Vercel system env vars stay exposed.
- `AUTH_HMAC_KEY` on Railway (API): `[A-Za-z0-9_-]{43,128}`, distinct from every `INTERNAL_API_KEY*`; boot fails without it. `SHOW timezone` on Railway's Postgres must be UTC (OTA-200).
- Cloud runs: Node 22 (repo wants 24). Install with `--config.engine-strict=false --ignore-scripts`, then `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 pnpm exec prisma generate`; integration via apt Postgres 16; argon2 specs fail; Google Fonts blocked: `next build --webpack` with `NEXT_FONT_GOOGLE_MOCKED_RESPONSES`.
- OTA-203 (Farouk): disable "Claude" workflow, revoke `CLAUDE_CODE_OAUTH_TOKEN`, delete `claude-ok` label, close Dependabot #112, delete ~30 merged branches holding `claude.yml`. Squash merges add an AI co-author trailer (Farouk decides).
- OTA-207 questions for Farouk: HMAC privacy sentence; 429/`throttled` wording; 60/min per network cap and shared-NAT trade-off; beta gate.
## Known bugs
- Two ADRs share 0016 (`0016-anime-search`, `0016-catalog-lists`): renumber one. `next build` type check fails on main (`SeasonResultsView` export from `app/season/page.tsx`) though CI is green: check CI's build before ticketing.
- `Cover` has no fallback when an image fails (no ticket).
- Search filter logs every 5xx with a stack, unthrottled; one visitor can take all 4 search slots. Web search must forward `clientIp` and debounce.
- Auth DTOs (sign-in, confirm) need `isWellFormed()` (lone surrogates become U+FFFD); no route test of the 30/identifier/hour ceiling; API should reuse shared `isSessionToken()`.
- Sign-out (OTA-206): a stale action id after a deploy lands in `failed` until a reload; a no-JS submit gets a 409; OTA-222 Minors: move the clear effect from `SignUpForm` to `SignUpPanel`, and password-manager autofill of the hidden sign-in password on a hard load of `/auth?mode=sign-up`.
## Notes
- Merging (OTA-202): autopilot merges when CI is green and Fable review has no Critical; `.github/workflows/*`, `.github/actions/*`, `.github/autopilot-protected-paths` stay with Farouk. Each PR writes `docs/progress/OTA-<n>.md`; `/ship` folds them here only when no other open PR changes this file.
- Linear auto-moves a ticket to Done when a slice PR merges (OTA-140 was reopened by hand).
- Sign-up gate (ADR 0020, before sign-up opens): email budget in `dispatch` before any real `EmailSender`; keyed email hash on the hold; 24 h per-email cap on unbound confirm passwords; 40P01 to 503; /48 tier for sign-up and sign-in. No API rollback below 1e-ii-b once open.
- Web contracts (ADR 0020): normalised identifiers, `X-Client-Ip`, no auto-retry of `AUTH_BUSY` or resend, `ol_signup` `__Host-` set only by the sign-up action, 401 from confirm is not a session expiry. Successes count toward 5 per identifier+IP per 15 min: E2E and screenshot runs reuse sessions or use distinct users.
- Card links: `animeLink()` gives `/anime/<slug>` only when `imported`, else `/anime/anilist/<id>` nofollow; `prefetch={false}`. Follow-ups: `main` ruleset (PR + CI); `autopilot-merge.yml` should delete head branches; charter's "private repo" line is stale; OTA-182: Farouk confirms privacy wording, flip `SEARCH_INDEXING` at launch; OTA-139: Farouk confirms the cookie wording in the privacy page, gate `cookies` import to its three files, `Cache-Control` on /faq and /auth/check-email, L3, L5, L6.
