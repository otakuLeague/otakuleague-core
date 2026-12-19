# 0022: Watchlist model and write API

Status: accepted (2026-11-30, OTA-141). Applies the "Purge and user data" rule of [ADR 0006](0006-anime-data-sources.md). Builds on ADR 0015 (sessions) and ADR 0002 (errors).

## Context

Members need to track anime: a status, episodes watched, a score, a favourite flag and two dates. The old site (docs/PARITY.md) trusted the body, never validated score or episodes, had no remove action and showed a "Completed" the database did not hold. Later tickets read these rows: My List (OTA-142), MAL import (OTA-143), XP (OTA-144).

Constraints: `anime` is a cache. A row is deleted after 30 days unviewed, and at once when a source flags it adult or it is taken down. Not every anime has an AniList id. The nightly backup keeps `anime` rows but not their snapshots. Cloud runs test on Postgres 16, production is 18.

### Requirements

Functional:

1. A member can set their entry for an anime we hold (`PUT`), with every field in one request.
2. A member can remove their entry (`DELETE`).
3. Each change of status leaves a `WatchlistActivity` row that OTA-144 can turn into XP.

Non-functional, with numbers (assumption: 10,000 members x 300 entries = 3M rows, under 1 GB with indexes, about 10 writes a second at peak; one Postgres holds this with room to spare):

1. Latency: a `PUT` costs at most 6 statements after the session lookup, all on primary keys; p95 under 50 ms at the API. No cache, queue or new dependency.
2. Concurrency: N parallel `PUT`s for one member and anime give exactly 1 entry, 0 answers in 5xx, and activity rows that chain (each `fromStatus` is the previous `toStatus`). N identical parallel `PUT`s give exactly 1 activity row.
3. Idempotency: a replayed `PUT` stores the same fields and adds 0 activity rows; a replayed `DELETE` answers 204.
4. Purge safety: the 30-day purge deletes 0 member rows and still deletes every unlisted anime; cost is one anti-join on an indexed column. *Superseded by [ADR 0026](0026-keep-catalog-data.md): kept for good, no purge.*
5. Migration: additive only (1 enum, 2 tables, 0 changes to existing columns, 0 backfill). An API rollback needs no down migration, but once entries exist a rollback below slice 1a makes the nightly purge fail on listed anime and blocks adult/takedown removal (no data loss): roll forward instead. No web change, so deploy order is free.

Consistency or availability: **consistency** for writes. The entry and its activity log must agree, because a doubled or lost "completed" is wrong XP. Both are written in one transaction. List reads (slice 2) may be stale: availability.

## Options

1. **Entry keyed by `(user_id, anime_id)` with our own `anime.id` in the route; one short transaction that locks the entry row.** Chosen.
2. **AniList id in the route and the row.** Rejected. It is on every card and never changes, but an anime known only to MyAnimeList has none, the id is hidden when the AniList kill switch is off, each write needs an extra lookup, and a card that is not imported would push us to import inside a write (a source call, import tokens and a 429 on a `PUT`). The entry would also have no foreign key to the data its rules read.
3. **Optimistic concurrency (`version` column, `If-Match`, 409 on a stale tab), or one statement with `RETURNING old.status`.** Rejected for now. The first adds a header, an error code and a web retry flow for a conflict that costs one overwritten field. The second is the charter's "one atomic statement" and is exact, but needs Postgres 18 and cloud runs test on 16; before 18 a single statement cannot see the old status when two requests insert at once.

## Decision

**Core entities:** `WatchlistEntry`, `WatchlistActivity` (new); `User`, `Anime` (exist; one relation field each).

**Model** (migration `watchlist`; CHECKs in SQL only, like the auth tables):

| `watchlist_entry`           | Type                    | Rule                                         |
| --------------------------- | ----------------------- | -------------------------------------------- |
| `user_id`                   | uuid, FK `app_user`     | `ON DELETE CASCADE`; primary key, first part |
| `anime_id`                  | uuid, FK `anime`        | `ON DELETE RESTRICT`; primary key; own index |
| `status`                    | enum `watchlist_status` | `WATCHING COMPLETED ON_HOLD DROPPED PLANNED` |
| `episodes_watched`          | integer                 | CHECK `>= 0`                                 |
| `score`                     | smallint, null          | CHECK 1 to 10; null means unrated            |
| `favourite`                 | boolean                 |                                              |
| `started_on`, `finished_on` | date, null              | CHECK `finished_on >= started_on`            |
| `created_at`, `updated_at`  | timestamptz(3)          | from `Clock`                                 |

`watchlist_activity`: `id` uuid (from `Random`), `user_id` (FK, cascade), `anime_id` uuid **with no foreign key**, `from_status` (null = entry created), `to_status`, `occurred_at`; index `(user_id, occurred_at)`. It is an append-only log of facts. It must outlive the entry (a delete and re-add must not hide an earlier completion from OTA-144) and the anime (purge, takedown), so nothing cascades into it except the account.

The API spells statuses in lower case (`watching`, `completed`, `on_hold`, `dropped`, `planned`), like `AnimeIdSource`. The old `REWATCH` status is not kept; a rewatch count is not part of this ticket.

**Id choice.** `:animeId` is `Anime.id`, the uuid in `AnimeDetails.id`. Only an anime we hold now can be listed. A card that is not imported (ADR 0018) has no uuid: the member opens the anime first. If OTA-142 wants an "Add" button on cards, list entries gain an additive `animeId: string | null`.

**API** (both behind `SessionGuard`; the member comes from `@CurrentSession()`, never the body):

- `PUT /me/watchlist/:animeId`, body `{ status, episodesWatched?, score?, favourite?, startedOn?, finishedOn? }`. It replaces the whole entry: an omitted field takes its default (0, null, false, null, null), it does not keep the stored value. 200 with the stored entry, for a create and an update alike, `Cache-Control: no-store`.
- `DELETE /me/watchlist/:animeId`: 204, also when no entry exists. It does not look the anime up.

Errors: 400 `VALIDATION_FAILED` (param not a uuid, body, impossible date, `finishedOn` before `startedOn`); 401 `UNAUTHORIZED` and 403 `INTERNAL_KEY_REQUIRED` from the guards; 404 `ANIME_NOT_FOUND` on `PUT` when no `anime` row has that id. No new error code.

**Data flow**

```mermaid
flowchart LR
  put["PUT /me/watchlist/:animeId"] --> guard["SessionGuard: userId"]
  guard --> count["AnimeService.episodeCountOf(animeId)"]
  count -->|"no anime row"| nf["404 ANIME_NOT_FOUND"]
  count --> rules["watchlistEntryFieldsFrom(body, episodeCount), pure"]
  rules --> tx["transaction: lock entry row, create or update, activity if status changed"]
  tx --> out["200 entry"]
  purge["30-day purge"] -->|"skips anime with an entry"| anime[("anime")]
  removal["adult flag or takedown"] -->|"deletes its entries, then the anime"| anime
```

**Rules, simplest first** (pure functions in `watchlist-rules.ts`, called by the service):

- **Episode count** is the merged value of enabled sources. Null, zero or negative means unknown.
- **Cap.** With a known count, `episodesWatched` above it is stored as the count, silently; the response is the truth. With an unknown count (airing, source gap, snapshots missing after a restore) the typed value is kept, up to the DTO bound of 10,000.
- **Completing.** `completed` with a known count stores the count, whatever was sent. With an unknown count the typed value stays.
- **Nothing automatic the other way.** Reaching the count does not set `completed`; no date is filled in by the server (it does not know the member's day). The web sends both.
- **Activity.** One row when the entry is created (`fromStatus` null) and one for every change of status. None for a change of episodes, score, favourite or dates, none for a `DELETE`.

### Deep dives

- **Concurrency (2) and idempotency (3).** One READ COMMITTED transaction: `SELECT status ... FOR UPDATE` on the entry, then create or update, then the activity row when the status differs. A second request waits on the row lock and reads the committed status, so the log chains. Two first inserts: the loser gets a unique violation (P2002) and the transaction runs once more, now on the update path. `DELETE` is one statement and waits on the same lock. The new fields depend only on the body and the episode count, never on the stored row, so a replay stores the same values.
- **Latency (1).** One anime read by primary key with its snapshots (outside the transaction: the count is slow reference data), then lock read, write, optional activity insert. No source call and no view: a `PUT` never imports, refreshes or moves `lastViewedAt`.
- **Purge safety (4).** `purgeUnviewed` adds "has no watchlist entry" to both its batch read and its delete; in the read too, or a full batch of listed anime would loop forever. `RESTRICT` is the backstop: if an entry lands between the read and the delete, the whole nightly purge run stops until the next day and logs a warning; no member row is ever deleted by a missed filter. `CASCADE` was refused for that reason. *Superseded by [ADR 0026](0026-keep-catalog-data.md): kept for good, no purge.*
- **Anime removed upstream.** An adult flag or a takedown must delete the anime, so `remove()` deletes that anime's entries first, in the same transaction. The member loses the entry without notice; the activity rows stay. A source that merely drops an anime only loses its snapshot: the entry stays and the count becomes unknown.
- **Migration (5).** New tables only. Both are member data and stay in the nightly backup, which excludes tables by name.

## Consequences

Too simple, on purpose:

- **Two tabs: the last `PUT` wins for the whole entry.** A stale tab can undo a score set in another. Revisit with option 3 if members report it.
- **No per-member write limit yet.** A script could add an activity row per status flip without bound. No browser path reaches these routes until OTA-142, so the limit (`VisitorBuckets` keyed by user id, 429) is slice 3 and a hard gate for the web write UI.
- **A stored value can exceed a count that shrinks later**, and is not capped at aired episodes. Reads in slice 2 must clamp for display.
- **A rare 500.** If the anime is deleted between the count read and the first insert, the foreign key refuses the insert. A retry answers 404.
- **Listed anime are kept for as long as someone lists them**, and are refreshed only when their page is viewed. This widens what we keep from AniList (OTA-127 must mention it), and slice 2 must refresh the anime of a list page in the background or show stale titles.
- **`anime_id` in the activity log can point to a deleted anime**, and an anime purged and imported again gets a new uuid. OTA-144 decides what counts for XP; it must not trust member-typed dates.

Too complicated, not built: import on write, a `version` column, `PATCH`, a surrogate entry id, a queue or outbox for XP, rewatch count, notes, a privacy flag per entry.

Slices:

1. This ADR, the models and migration, purge and removal safety, `PUT` and `DELETE` with their tests. May ship as 1a (model, purge, removal) and 1b (routes) to stay under about 400 lines.
2. `GET /me/watchlist` (paginated, status filter, sort) and the public `GET /users/:username/watchlist`, with the sort indexes chosen there, background refresh of listed anime and the display clamp. Proposed addition: `GET /me/watchlist/:animeId` for the anime page. Public lists need Farouk's privacy wording.
3. The per-member write limit.

## Gates before writes open (slice 1b / 2)

- The per-member write limiter and an in-flight cap ship with the `PUT`/`DELETE` routes in 1b, not slice 3.
- `PUT` locks the user row before the entry (else it can deadlock with account deletion), or maps 40P01 to 503.
- A racing `PUT`'s P2003 maps to 404, not 500.
- Before 1b: the activity log retention rule, whether adult removal deletes activity rows, and whether adult/takedown removal deletes members' entries or leaves a tombstone (Farouk may weigh in).
- Before slice 2: the public list needs the Public/Private switch from docs/design/profile/README.md (private by default), a max page size and a per-visitor limit; listed anime need a budgeted re-check past their TTL.
- For OTA-143/149 (old-site import): map REWATCH, score 0 = unrated, rewatch_count and finish-before-start.
- Farouk, protected path: backup retention (60 days, public artifact) against the privacy policy's 30 days.

## Learnings

(Filled in when OTA-141 ships.)

## Addendum (2026-11-30, ADR 0023)

XP no longer reads the activity log: it uses a per-(member, anime) credit (ADR 0023), so the activity log's open retention rule no longer affects XP.
