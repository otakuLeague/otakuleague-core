# 0026: Keep catalog data permanently, refresh it on view

Status: accepted (2026-12-19, owner decision, OTA-104). Supersedes the 30-day purge of [ADR 0006](0006-anime-data-sources.md) (decision 10, OTA-173 item 3), [ADR 0008](0008-franchise-chain.md) item 10 (relation-node purge), the purge of [ADR 0016](0016-catalog-lists.md) (list pages) and the cast cache of [ADR 0025](0025-cast-and-crew.md) (rewritten the same day to permanent tables).

## Context

Every piece of source data is a cache today. `AnimePurgeScheduler` (`apps/api/src/anime/anime.module.ts`) runs a minute after boot, then daily, three deletes with one cutoff, `PURGE_AFTER_MS` (30 days, `apps/api/src/anime/cache-ttl.ts`):

- `AnimeImportService.purgeUnviewed`: anime nobody opened for 30 days (`last_viewed_at`), with their external ids, snapshots and search titles (cascade); watchlisted anime are skipped (ADR 0022).
- `FranchiseWalker.purgeUnused`: relation nodes no franchise view used for 30 days (`last_used_at`).
- `AnimeListService.purgeStale`: list pages fetched more than 30 days ago.

The nightly backup (`.github/workflows/db-backup.yml`) keeps the schema but not the data of `anime_source_snapshot`, `anime_relation_node` and `anime_list_page`. Both rules exist so that the cache never becomes what AniList's terms forbid (ADR 0006): "Using the AniList API as a backup or data storage service is strictly prohibited" and "Hoarding or mass collection of data from the AniList API is strictly prohibited."

**Owner decision (Farouk, 2026-12-19).** Whatever we store, we keep for good: an opened anime stays in the anime tables, fetched characters stay with their links to the anime, and we only check from time to time, for example when someone opens the anime or the character, whether something changed. Queries and the experience get better on our side, and we depend less and less on AniList. He was told that this is the "backup or data storage service" and the "hoarding" the terms quoted above forbid, and accepted that risk explicitly.

### Requirements

Functional:

1. Anything fetched from a source for a visitor (anime snapshots, franchise nodes, list pages, cast) stays stored until a takedown, an adult flag or the owner's runbook removes it.
2. A view of a stored item older than its lifetime refreshes it in the background (`refreshTtlMs`: 7 days, 1 day while airing or announced; list pages keep ADR 0016's lifetimes). A failed refresh keeps the stored copy.
3. The owner can stop every AniList call with one variable and remove AniList data with one runbook.

Non-functional:

1. **Traffic.** 0 new AniList requests. The bounds of ADR 0006 (OTA-173), ADR 0016 and ADR 0019 are unchanged: cold imports 3 per minute site-wide and 5 per visitor burst, the list fetch bucket, the background fillers. Re-imports of purged anime (1 request and 1 token each) disappear.
2. **Size.** Bounded by AniList's catalogue, not by time. Assumptions (unmeasured): about 20,000 anime × about 20 KB of snapshots and titles = about 400 MB at the full catalogue; list pages are one row per key and page, overwritten on refresh (realistic under 10 MB; the validated key space caps them at about 3.4 GB); cast in ADR 0025 (under 1 GB at the full catalogue). One PostgreSQL holds it (charter section 9).
3. **Availability.** With AniList down, every stored item answers 200 whatever its age (was: the last 30 days).
4. **Removal.** A takedown is deleted within 24 h; an adult flag deletes the anime at its next refresh (unchanged).
5. **Recovery.** The daily backup holds catalog data: a restore needs 0 AniList requests to get the catalogue back (RPO 24 h, like the rest of the database).

**Consistency or availability: availability.** Stale catalog data harms nobody; every answer carries its source and fetch time.

## Options

1. **Keep permanently, refresh on view (chosen).** A deletion of code, no new table, job or dependency.
2. **Keep the 30-day purge (status quo).** Rejected by the owner: every quiet month erases what visitors built up, a re-import costs a request and a token, and character and person pages would rest on data that disappears.
3. **Bulk-import the catalogue once** to stop depending on AniList sooner. Rejected: 20,000 anime plus their casts is tens of thousands of requests competing with visitors in a 30-per-minute budget for days, and it is the "mass collection" of the terms in its plainest form. Growth stays visitor-driven (ADR 0006 decision 1 stands).
4. **A scheduled refresher** that re-fetches everything stored. Rejected: its cost grows with stored rows (20,000 anime every 7 days is about 2 requests per minute for anime alone, more for casts) for data nobody reads; refresh on view spends only on what is read.

## Decision

Core entities, API and data flow are unchanged, minus the purge job: a read serves the stored row at once and queues a background refresh when it is older than its lifetime.

1. **Removed.** `AnimePurgeScheduler`, `purgeUnviewed`, `purgeUnused`, `purgeStale`, `PURGE_AFTER_MS` and their tests. `refreshTtlMs` is unchanged.
2. **Kept as they are.** Refresh on view; adult deletion (an anime any source flags adult on a refresh is deleted with everything that cascades from it); takedown deletion within 24 h; the kill switch `ANIME_SOURCE_ANILIST_ENABLED` (off: no AniList call, everything AniList stored hidden from every response, nothing deleted); on-demand import only; the cold-import cap and negative cache (ADR 0006, OTA-173), the visitor buckets (ADR 0019), the list fetch bucket (ADR 0016), the `robots.txt` rule; the one AniList limiter. The `RESTRICT` from watchlist entries to `anime` (ADR 0022) stays and now guards only removal.
3. **`last_viewed_at` and `last_used_at` stay**, with their hourly writes and the `last_viewed_at` index. Nothing deletes by them any more: they are the "who still reads this" signal for the runbook's scoped option (item 5) and dropping them would make the old behaviour impossible to restore by SQL. The schema comments say so.
4. **Backups include catalog data.** The three `--exclude-table-data` lines for `anime_source_snapshot`, `anime_relation_node` and `anime_list_page` go; ADR 0025's cast tables are never excluded; the auth tables stay excluded. A backup that drops what we decided to keep would make a lost database re-import everything from AniList, the dependency this decision wants to shrink. Cost: a larger dump. The first run after the change records the dump size in `docs/deploy.md`; above 1 GB (60 days of artifacts), revisit. Keeping AniList data in backups is the "backup" use the terms name: part of the accepted risk.
5. **"AniList refuses us" runbook** (ADR 0006, OTA-192 update) stays as the emergency option, extended. Its SQL is written in `docs/deploy.md` and run once on the dev database in the purge-removal PR:
   1. `ANIME_SOURCE_ANILIST_ENABLED=false`, restart the API.
   2. The ADR 0016 identity runbook without a window; `DELETE FROM "anime_list_page";`.
   3. AniList-only tables: `anime_relation_node`, and the cast tables of ADR 0025 (deleting `person`, `character` and `anime_cast_fill` rows removes every link by cascade).
   4. AniList snapshots, and the anime and identities watchlists hold: a re-decision, as before.
   5. Lighter variant, if AniList only asks us to limit retention: the old purge as SQL (`last_viewed_at` older than N days, watchlisted anime skipped; relation nodes by `last_used_at`; cast links go with their anime).
   6. Run the backup once after the cleanup, then delete the older backup artifacts (each holds AniList data for up to 60 days).
6. **Docs.** ADR 0006 (decision 10, "What we must not copy", OTA-173 item 3 and its "cap bounds the rate" consequence, "Purge and user data"), ADR 0008 item 10, ADR 0016 catalog lists (requirements 3 and 5, Purge, Deep dives), ADR 0016 anime search (sizing line), ADR 0022 (purge safety) and `docs/architecture.md` get a one-line pointer to this record; their text is history and is not rewritten.

## Deep dives

- **Traffic (1).** No new call path. The only change in requests is downward: a purged anime opened again used to cost a cold token and 1 request; it is now a warm read plus, at most, one background refresh per lifetime.
- **Size (2).** Worst case at the full catalogue, everything opened: anime about 400 MB, cast under 1 GB (ADR 0025), list pages bounded by keys. Search's trigram index was already sized for 120,000 titles (ADR 0016 anime search). Railway disk is the cost to watch, not PostgreSQL's capacity.
- **Availability (3).** Nothing expires on read or by age. A failed refresh starts the limiter's cool-down and leaves the stored copy.
- **Recovery (5).** Restore = schema + data from the latest dump; the next view of each item refreshes it if it is past its lifetime.

## Consequences

- **Accepted risk (owner, 2026-12-19).** We keep AniList data permanently and back it up, which AniList's terms forbid. AniList may block or revoke us; then the runbook above applies and the page shrinks as ADR 0006 "No clean plan B" describes. The commercial-licence threshold and the tracker clause of ADR 0006 are unchanged.
- **Too simple: a patient crawler now builds a permanent copy through us.** Before, up to 4,320 cold imports a day were purged after 30 days; now they stay. At the global cap, many addresses could import the whole catalogue (about 20,000) in about 5 days. Bounds are unchanged (ADR 0019 per-visitor buckets, `robots.txt`). Watch the cap warning: if it fires on several days, ADR 0019's follow-ups (a Vercel firewall rule, a /48 bucket) come before launch.
- **Too simple: an anime nobody opens is never re-checked.** Its data can be years old (its fetch time says so), and an anime AniList later flags adult stays stored, and can appear in search and lists, until someone opens it and its refresh deletes it. With the purge this window was at most 30 days without a view; now it is unbounded. Open question below.
- **Too complicated?** No: the change deletes a job and three backup exclusions. Not built: a scheduled refresher, a bulk import, a retention setting.
- Rollback: revert the code; nothing is lost by it (the next purge would only delete again).

## Slices

One PR (under 400 lines, mostly deletions), **before** ADR 0025's cast tables so that they are permanent from their first row and need no purge code: the purge code and tests above, schema comments, `db-backup.yml` (security-reviewer: workflow change), the runbook in `docs/deploy.md`, the pointers of decision 6. Tests: an anime not viewed for 31 days is still served and refreshed on view; a list page older than 30 days is served stale and refreshed; no scheduler is registered.

## Owner's answers (2026-12-19)

- A slow background re-check of rows not refreshed for 90 days (at most 1 request per minute, free limiter slots only): yes, built after the Cast tab ([OTA-231](https://linear.app/otakuleague/issue/OTA-231)). It bounds the adult-flag window above.
- Jikan (MyAnimeList) snapshots are kept for good too: one rule for every source.
- Backups: the first run records the dump size; past 1 GB we revisit.

## Learnings

- 2026-12-19: the 30-day purge was a terms-compliance device, not a product need; the owner chose permanence and accepted the terms risk explicitly. Recording the risk and keeping the kill switch and the runbook keeps the decision reversible.
