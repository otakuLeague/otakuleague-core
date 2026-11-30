# 0023: XP and levels from watch activity

Status: proposed (2026-11-30, OTA-144). Builds on [ADR 0022](0022-watchlist.md) (watchlist writes and `WatchlistActivity`). Point values, the daily cap and the "no refund" rule are Farouk's to confirm before slice 2 ships.

## Context

Members earn XP for watching; XP gives a level (header menu, profile) and a season rank (OTA-145). The old site (docs/PARITY.md, section 5) kept the level curve in code, but its point values, daily caps and cooldowns lived in database tables we do not have. Its XP was granted by a second client call whose failures were swallowed, and inline +1 and imports granted nothing.

Constraints: everything a member reports is self-declared (we cannot check that an episode was watched). ADR 0022 logs status changes only, and its retention rule is still open. `startedOn` and `finishedOn` are member-typed and must not be trusted. `anime` is a cache: an anime purged and imported again gets a new uuid. The designs already fix three things: level is lifetime and never resets, the leaderboard is per season (UTC quarters, Farouk 2026-11-12, docs/design/leaderboard), and the client never computes an award (docs/design/profile, docs/design/my-list).

### Requirements

Functional:

1. A member earns XP when a watchlist write shows new watching: per newly watched episode, and once per completed anime.
2. Lifetime XP gives a level and a progress ratio, the same on the API and the web (the old triangular curve, for parity).
3. XP is kept per member (lifetime) and per member and season, for the XP bar and the season board.

Non-functional, with numbers (assumption, as ADR 0022: 10,000 members, 3M entries, about 10 writes a second at peak):

1. Abuse bound: at most 200 XP per member per UTC day, whatever the number or size of the writes. A write of 10,000 episodes costs O(1) (arithmetic on counts, no loop per episode).
2. Loops: a replayed `PUT`, N status or episode flips back and forth, and a delete then re-add all award exactly 0 after the first award.
3. Consistency: N parallel writes by one member never pass the cap, and lifetime XP equals the sum of that member's season totals (0 drift).
4. Latency: at most 2 more reads (credit, locked account row) on every `PUT`, the account row insert-if-missing, and 3 more writes on a `PUT` that awards, all by primary key. ADR 0022's p95 under 50 ms holds. No cache, queue or new dependency.
5. Exactness: `levelOf` is exact at every threshold up to 2,147,483,647 XP (the column's maximum, level 6,554).
6. Migration (slice 2): additive only (3 tables, 0 changes to existing columns, 0 backfill). Slice 1 has 0 migrations, 0 routes, 0 UI.

Consistency or availability: **consistency** for awards. The award is written in the watchlist write's transaction (same Postgres, so no availability is lost), never by a second call that can fail alone. Reads of XP (bar, profile, board) may be stale: availability.

## Options

1. **Award at write time from the stored entry, against a small "already credited" row per member and anime; totals incremented in the same transaction.** Chosen.
2. **Recompute XP from the activity log** (on read or by a job). Rejected. The log holds no episode numbers, its retention is undecided (a pruned log would lower levels), a rule change would rewrite every member's level although XP "never resets", and a daily cap replayed over a whole history is O(history) per member.
3. **A new episode-progress activity kind, one row per change of `episodesWatched`.** Rejected. ADR 0022 refused it on purpose (a row per +1, without bound for a script), and the rule only needs the highest count already credited: one integer.
4. **Refund XP when an anime is un-completed or removed.** Rejected. Levels would go down, a refund needs negative awards and a season to charge them to, and the credit row already makes the loop worth 0.

## Decision

**Core entities:** `AnimeXpCredit`, `XpAccount`, `SeasonXpTotal` (slice 2); `WatchlistEntry`, `WatchlistActivity`, `User` (exist).

**XP sources** (constants in `apps/api/src/xp/xp-rules.ts`, the server owns them):

| Source            | Points | Counted                                                                  |
| ----------------- | ------ | ------------------------------------------------------------------------ |
| `episodeWatched` | 5      | each episode above the highest count already credited for that anime     |
| `animeCompleted` | 50     | once per member and anime, ever, when the stored status is `COMPLETED`   |

A 12-episode show is 110 XP (level 2 on the first finished show). Nothing else earns XP in v1: adding, `watching`, `dropped`, rating (the old `list.*` keys), rewatches and imports give 0. They cost one request each and say nothing about watching.

**Where "episode watched" comes from.** Not from the log. Inside the `PUT` transaction the service holds the entry as stored (after ADR 0022's caps) and passes its `status` and `episodesWatched` to the rules. `WatchlistActivity` stays status-only; no schema change to it.

**Rules, simplest first** (`xpAwardFor`, pure):

- **Credit.** `AnimeXpCredit` = `{ episodesCredited, completionCredited }`, absent means `{ 0, false }`. New episodes = `max(0, episodesWatched - episodesCredited)`. The bonus is due when the status is `COMPLETED` and `completionCredited` is false. Episode XP does not depend on the status (6 episodes then `dropped` earned 30).
- **Daily cap.** 200 XP per member per UTC day. The day is `utcDayOf(occurredAt)` (`YYYY-MM-DD`), and `occurredAt` is the write's one `Clock.now()`: never a member-typed date, never SQL `now()`, never a time zone sent by the client (a member could pick two days). The award is `min(earned, 200 - awardedToday)`.
- **The cap consumes.** The credit always advances to what was seen, even when the cap cut the award to 0. XP lost to the cap is gone. Otherwise a member could bulk-add 500 finished anime and collect 200 XP a day forever by re-sending them.
- **Undo and redo.** Un-completing, lowering episodes or `DELETE` change no credit and take back no XP. Completing again, raising episodes back or re-adding earns 0: the credit row has no foreign key to the entry or the anime and outlives both (only the account deletes it).
- **500 episodes at once** is one award of `min(500 x 5 + bonus, what is left today)`, so at most 200, and the credit moves to 500.
- **Outcome** is a union: `awarded` (points, new credit, new daily counter), or `not_awarded` with `nothing_new` (write nothing) or `daily_cap_reached` (write the credit only). The web never shows "0 XP".

**Level curve** (`packages/shared-types/src/xp.ts`, used by both apps: the API for award answers and the board, the web for the bar). Level `L` starts at `100 x (L - 1) x L / 2` XP: L2 100, L3 300, L4 600, L5 1,000, L10 4,500, L50 122,500. Level `L` spans `100 x L` XP. XP at or below 0 or NaN is level 1, fractions are floored, and XP above `XP_MAX` (2,147,483,647, the `integer` column maximum) or Infinity counts as `XP_MAX` (level 6,554), so no input can loop. `levelProgressOf(totalXp)` gives level, XP into the level, the level's span and a ratio in `[0, 1)`. No maximum level. At the cap a member reaches level 38 in a year; at about 30 XP a day, level 15.

**Season.** `xpSeasonOf(occurredAt)` reuses `currentSeason` (UTC quarters, `apps/api/src/anime/anime-list.query.ts`, or the shared helper once OTA-194 lands) with one fold: any instant before 2027-01-01T00:00Z is Winter 2027, because the first season runs from launch to 2027-03-31 and there is no Fall 2026 board. Built in slice 2, where it is first used.

**Storage (slice 2), incremental, never recomputed:**

- `xp_anime_credit`: `user_id` (FK, cascade), `anime_id` uuid with no foreign key, `episodes_credited` (CHECK `>= 0`), `completion_credited`; primary key `(user_id, anime_id)`. At most one row per entry ever written: 3M rows.
- `xp_account`: `user_id` primary key (FK, cascade), `lifetime_xp` (CHECK `>= 0`), `cap_day` (date, always read back as `YYYY-MM-DD` text, for example `to_char(cap_day, 'YYYY-MM-DD')`, so a host time zone cannot shift it), `cap_day_xp` (CHECK `BETWEEN 0 AND 200`). One row per member; a counter of another day reads as 0. Clock skew: a stored day later than `now` also reads as another day and resets the counter, bounded by the skew (one extra cap's worth per flip).
- `xp_season_total`: `user_id`, `year`, `season` (`AnimeSeason`), `xp` (CHECK `>= 0`); primary key `(user_id, year, season)`. The board's sort index is OTA-145's choice.

**API.** Slice 1: none. Slice 2: the `PUT /me/watchlist/:animeId` answer gains `xpAward: { points, total, level, levelledUp, previousLevel } | null` (additive, OTA-183; shape from docs/design/profile). `DELETE` is unchanged. Slice 3: `GET /me` gains an additive lifetime XP field so the header makes no second call; an API without it renders no bar. No list endpoint here.

**Data flow (slice 2)**

```mermaid
flowchart LR
  put["PUT /me/watchlist/:animeId"] --> tx["transaction: lock user, lock entry, write entry and activity (ADR 0022)"]
  tx --> read["read xp_anime_credit and xp_account"]
  read --> rules["xpAwardFor(stored entry, credit, daily counter, Clock.now()), pure"]
  rules -->|"awarded"| write["write credit, account (lifetime, day counter), season total"]
  rules -->|"daily_cap_reached"| credit["write credit only"]
  rules -->|"nothing_new"| none["no XP write"]
  write --> out["200 entry + xpAward"]
```

### Deep dives

- **Abuse bound (1).** One cap, no cooldown and no per-write cap: the write limiter (ADR 0022, 1b) bounds requests, the credit row bounds repeats, the day counter bounds the rest. Midnight is a fixed boundary, so a member can earn 400 XP across 23:59 and 00:01 UTC; accepted.
- **Loops (2).** The rules read only the stored entry and the credit, never `fromStatus`, so no sequence of flips can produce a second award. The table-driven tests replay each loop 10 times and expect the total of one pass.
- **Consistency (3).** Every XP row of a member is read and written under the user row lock that ADR 0022's gate puts first in the `PUT` transaction (lock order: user, entry, XP rows). If 1b maps 40P01 to 503 instead of locking the user, slice 2 first runs `INSERT INTO xp_account ... ON CONFLICT DO NOTHING` (the first award has no row to lock), then `SELECT ... FOR UPDATE` on it, before reading the counter. Two parallel writes on different anime then see each other's day counter. An integration test sends N parallel `PUT`s and checks the cap and `lifetime_xp = SUM(xp_season_total.xp)`.
- **Latency (4).** One read joining credit and account by primary key on every `PUT`; up to three upserts by primary key on an award. Nothing on `DELETE`.
- **Exactness (5).** `levelOf` estimates with the closed form `floor((sqrt(1 + 8 x xp / 100) - 1) / 2)`, then corrects against the integer thresholds of `levelStartXp`, which are the definition. A test walks every level from 2 to 6,554: `levelOf(start) = L` and `levelOf(start - 1) = L - 1`.

## Consequences

Too simple, on purpose:

- **The cap bounds cheating, it does not stop it.** A script sits at 200 XP a day (18,000 a season) against about 30 for an honest member; cheaters tie at the cap and the tie-break is account age. One-episode entries (music videos, shorts) give 55 XP each. OTA-145 decides whether the board needs more (for example no XP above aired episodes).
- **No award ledger.** We cannot show or replay why a member has their XP, and a rule bug is fixed forward only. Revisit with the second XP source (quizzes, achievements): an `xp_event` table then becomes worth its rows.
- **A legitimate binge above 200 XP in one UTC day loses the rest**, and the day is UTC, not the member's.
- **Point values are guesses.** They are constants; changing them applies to later awards only.
- **`completed` with 0 episodes on an unknown count earns the bonus**, and an anime purged and imported again (new uuid, 30 days unlisted) can be credited again. Both stay under the cap.
- **Imports (OTA-143, OTA-149) must write credits with 0 points**, or an imported list becomes 200 XP a day by re-sending it. Entries written between ADR 0022 slice 1b and slice 2 here have no credit and earn on their next `PUT`; no backfill.
- **Adult removal:** a credit row keeps the uuid of a removed anime, like the activity log. It follows whatever ADR 0022's open gate decides for activity rows.

Too complicated, not built: an award ledger, refunds, cooldowns, streaks, per-action keys, multipliers by format or length, a queue or outbox, Redis counters, member time zones, rule versions, a maximum level.

Slices:

1. This ADR, `levelOf` and `levelProgressOf` in shared types, `xpAwardFor` and `utcDayOf` in `apps/api/src/xp/xp-rules.ts`, with table-driven unit tests. No caller yet.
2. After ADR 0022 slice 1b: migration (3 tables), `xpSeasonOf`, the award inside the `PUT` transaction, `xpAward` in the answer, the daily-cap and parallel-write integration tests.
3. The XP bar in the header menu and on the profile (web), with the additive `GET /me` field.

## Open for Farouk

- Confirm 5 per episode, 50 per completion and 200 per UTC day (docs/design/my-list question 3). The mockups' +40, +80 and +320 are placeholders.
- Confirm no refund on remove or un-complete (docs/design/my-list question 2): the credit row is the answer to add/remove farming.
- Confirm the fold of every instant before 2027-01-01 into Winter 2027 now that launch has no fixed date (OTA-149).

## Learnings

(Filled in when OTA-144 ships.)
