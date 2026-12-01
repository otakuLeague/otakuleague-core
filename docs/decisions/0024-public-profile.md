# 0024 — Public profile

Status: proposed (2026-12-01, OTA-145). Builds on [ADR 0015](0015-authentication.md) (users, `usernameKey`, `GET /users/availability`), [ADR 0022](0022-watchlist.md) (watchlist, activity, its "Public/Private switch, private by default" blocker) and [ADR 0023](0023-xp-and-levels.md) (XP, level, season rank). Design: docs/design/profile/README.md. Parity: docs/PARITY.md, `/u/[username]` and `/settings/edit-profile`.

## Context

`/u/[username]` shows who a member is, how far along they are and what they love. `app_user` has no bio, avatar or visibility. Watchlist writes (ADR 0022 slice 1b) and XP storage (ADR 0023 slice 2) are not built, so stats, favourites, activity, level and rank have no source yet. The old site exposed every profile and served it through a service-role client whose view model carried the email (PARITY 7). Two of our documents disagree on the default: the design says Public, ADR 0022 says private.

## Requirements

Functional: (1) anyone can open `/u/<username>` and see what the owner allows; (2) the owner can edit bio and visibility; (3) visitors of a private profile see only the header.

Non-functional:
1. **Privacy:** a private answer carries exactly the header keys (tested by key set); no query on this route selects `email`, `password_hash` or session data.
2. **Latency:** API p95 under 50 ms in slice 1 (one lookup on the unique `username_key` index), under 150 ms after slice 4's aggregates for a 2,000-entry list.
3. **Freshness:** a visibility change, rename or bio edit reaches visitors immediately via tag revalidation, at worst after 60 s (the web's `revalidate`).
4. **Load (assumption):** 10k members and 100 profile views a minute at launch; one Postgres serves this with no cache layer.
5. **Migration:** additive only (1 enum, 2 columns, 1 CHECK: 1 to 300 code points and not whitespace-only); `NOT NULL DEFAULT` is metadata-only in Postgres 18, so no table rewrite and no backfill.

**Consistency vs availability:** availability. A profile seen 60 s stale harms nobody, except a Public → Private flip, which is bounded by requirement 3.

## Options

1. **Columns on `app_user` + one viewer-independent read** (chosen).
2. **A separate 1:1 `user_profile` table.** Rejected: no independent lifecycle, one more join and one more insert at sign-up for 2 columns. Revisit if profile columns pass about 10.
3. **One endpoint that varies by viewer** (session optional; the owner gets private fields). Rejected: a response that depends on the caller cannot be cached per username and risks serving an owner's view to a visitor. The owner reads `GET /me/profile` (slice 3, `no-store`) instead.

## Decision

**Core entities:** `User` (+ `bio`, `profileVisibility`), `UserProfile` (read model), later `WatchlistEntry`, `WatchlistActivity`, `XpAccount`.

**Fields on `app_user`:**
- `bio TEXT NULL`, CHECK `char_length(bio) BETWEEN 1 AND 300 AND bio ~ '\S'` (code points, parity 300; no whitespace-only bio). Plain text, NFC, line breaks kept; the slice 3 write trims, refuses control characters other than `\n` and invisible format characters (U+200B-U+200F, U+202A-U+202E, U+2060-U+2064, U+2066-U+2069, U+FEFF), and stores an empty bio as NULL.
- `profile_visibility` enum `PUBLIC | PRIVATE`, `NOT NULL DEFAULT 'PRIVATE'`.
- **No avatar or banner column in v1 of this ticket.** The avatar is initials (first two characters, uppercased) on a gradient whose hue the API derives from the user id (`avatarHue`, 0-359), so it survives a rename and the id is never published. No banner (striped surface). Uploads need object storage, presigned URLs, image licensing and abuse handling: their own ADR and ticket (PARITY marks uploads v1, so that ticket blocks launch, not this one). Preset avatars were rejected: art to source and license, for little gain.
- Birthday is out of scope: not in OTA-145's criteria, and it is extra personal data that belongs with the 18+ settings work.

**Default PRIVATE, against parity and the design.** Reasons: (a) asymmetric reversibility: changing the default to Public later exposes nobody who already exists, while starting Public and moving to Private leaves every earlier member exposed; (b) GDPR Art. 25 (privacy by default: data not made accessible to an indefinite number of people without the person's action); (c) it settles ADR 0022's blocker with one switch: `profileVisibility` also governs the public list (ADR 0022 slice 2). Cost: until a member opts in, visitors see the private header. The owner notice and the edit dialog offer "Make my profile public". Old-site imports (OTA-149) start PRIVATE too unless Farouk decides otherwise.

**Who sees what** (header = username, avatar, join date, level and XP, season rank: the leaderboard shows these anyway):

| Viewer | Public profile | Private profile |
| --- | --- | --- |
| Visitor or other member | header, bio, stats, favourites, recent activity, list link | header and a "This profile is private" panel |
| Owner (`GET /me/profile`, slice 3) | everything + completion card | everything + "Your profile is private · Change" |

Sub-routes (`/favourites`, `/achievements`) of a private profile answer 200 with `{ visibility: 'private' }` and no items (design), never 404.

**API (slice 1):** `GET /users/:username/profile`, viewer-independent, no session read, behind the global `InternalKeyGuard` (preview key allowed: it is a GET with no side effect); an `open` caller (no key configured) is refused 403 `INTERNAL_KEY_REQUIRED`, like `SessionGuard` does.
- `:username` must match `USERNAME_PATTERN`, else 400 `VALIDATION_FAILED`. Lookup by `usernameKey = normaliseIdentifier(username)`, so any letter case answers, with `username` as stored (the web may redirect to that spelling).
- 404 `{ error: { code: "PROFILE_NOT_FOUND", message: "No member has this username." } }` for unknown, reserved, unverified and pending users alike (`email_verified_at IS NULL` is not found).
- Response `UserProfile` (`packages/shared-types/src/profile.ts`, with `isUserProfile`), discriminated on `visibility`:
  - shared header: `username`, `avatar: { kind: 'initials', hue }`, `joinedOn` (`YYYY-MM-DD`, UTC day of `createdAt`), `xp`, `seasonRank`;
  - `{ visibility: 'private' }` + header, nothing else;
  - `{ visibility: 'public' }` + header + `bio: string | null`, `stats`, `favourites`, `recentActivity`.
- **Not yet available is explicit, never a fake zero:** `xp`, `seasonRank`, `stats`, `favourites` and `recentActivity` are `{ state: 'not_available' }` until their slice adds `{ state: 'ready', ... }` (additive, OTA-183: the web ships the new variant's handling first, and its guard stays strict, accepting only `not_available`, until slice 4 adds `ready` to type and guard together). Zero is real only once the source exists (no `xp_account` row then means 0 XP).

**Caching and limits.** The API sends no `Cache-Control`, like the anime GETs; the web fetches with `next: { revalidate: 60, tags: ['profile:<usernameKey>'] }`, and slice 3's PATCH revalidates the tag of the new and the old key (rename, visibility, bio). No per-visitor limit in slice 1: it is one indexed read like `GET /anime/slugs/:slug/resolve`, which has none, and private-by-default leaves little to scrape. `ProfileReadLimits` on `VisitorBuckets` (copy `SearchLimits`, swept by `VisitorSweepScheduler`, 429 `PROFILE_VISITOR_LIMIT_REACHED`, token taken before the DB read) must ship before slice 2 (the first slice a browser can reach it); slice 4 only tunes it for the aggregate queries.

**Data flow (slice 2 onward):**

```mermaid
flowchart LR
  V[Visitor] --> W["/u/[username] (server component, revalidate 60, tag profile:key)"]
  W -->|apiClient| A["GET /users/:username/profile"]
  A --> DB[("app_user by username_key")]
  O[Owner] -->|"PATCH /me/profile (slice 3)"| A2[API] --> DB
  O -.->|"server action: revalidateTag(old, new)"| W
```

**Slices:**
1. Migration + read API (`GET /users/:username/profile`, all sections `not_available`).
2. Web `/u/[username]` (Overview, 404 page, private panel, tab routes with empty states, `/profile` redirect). Until slice 3, every profile renders private (default, nothing to edit): acceptable pre-launch.
3. Edit dialog + `GET /me/profile` + `PATCH /me/profile` (bio, visibility, username via ADR 0015 availability; bio is rendered as plain text in `<bdi>`, never auto-linked; a rename calls `isReservedUsername` and holds the old name like sign-up does) + tag revalidation.
4. After ADR 0022 slice 1b and ADR 0023 slice 2: `stats` (one aggregate query), `favourites` (6 on Overview; cursor list max 50 on `/favourites`), `recentActivity` (last 5 status changes, subject to ADR 0022's retention rule), `xp`, `seasonRank`, list link, `ProfileReadLimits`.
5. Link preview image per profile (Next `opengraph-image`, header fields only, so a private profile's image leaks nothing).

## Consequences

- Most profiles look private at launch until members opt in; parity users may notice. Reversible in one migration for new users.
- Too simple, accepted: no read limit in slice 1 (trigger above); a stale public view of up to 60 s if revalidation fails; a renamed name freed later lets old links show another member (parity behaviour, softened by the hold).
- Too complicated, not built: an API-side cache or Redis, ETags, view counters, a profile table, per-field visibility, uploads.
- `UserProfile` must never be built from a `select` that includes email or hash; the integration test pins the exact key sets.

## Open for Farouk

1. Private by default (this ADR) vs Public (design, parity); and the default for old-site imports.
2. Avatar and banner uploads: storage choice and ticket (launch blocker per PARITY).
3. `joinedOn` stays in the private header (the ticket says visitors of a private profile see the join date); drop it from the private answer if that is too much.

## Learnings

(filled in later)
