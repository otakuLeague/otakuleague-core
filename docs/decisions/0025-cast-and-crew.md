# 0025: Cast and crew: characters, people and credits stored permanently, fetched on first Cast tab view

Status: accepted (2026-12-19, OTA-104; web tab OTA-106, design OTA-105). Builds on [ADR 0006](0006-anime-data-sources.md) (AniList primary, one AniList limiter), [ADR 0008](0008-franchise-chain.md) (background walker, stored-only reads), [ADR 0016](0016-catalog-lists.md) (offset cursor) and [ADR 0019](0019-internal-api-key-and-visitor-import-limit.md) (per-visitor buckets). Storage rewritten the same day for [ADR 0026](0026-keep-catalog-data.md) (catalog data kept permanently): normalized permanent tables replace the per-anime `anime_cast_page` cache of the first version (option 2, superseded).

## Context

The anime page's Cast & Crew tab is a "Coming soon" placeholder (`apps/web/app/anime/[slug]/tab-page.tsx`). OTA-104 asks for the data: characters with their role, image, names and favourites; their voice actors per language (Japanese, English, French, Spanish, German…); staff grouped by role; favourite counts with their source; a paginated endpoint filtered by language and role. OTA-106 builds the tab: characters paired with voice actors, a remembered language switcher with the language in the URL, a role filter, a favourites sort, staff grouped by role, incremental loading for large casts, empty and spoiler states. Farouk wants working data first and design polish later, so the contract the web reads must be small and stable.

Constraints:

- **AniList is the only source** for characters, voice actors, staff and their favourites (ADR 0006 coverage table; favourites from AniList only, OTA-97). Its limit is degraded to **30 requests per minute** for the whole site (one slot every 2 s, 43,200 a day), shared by imports, refreshes, franchise walks and list pages. Terms: no "mass collection", no "backup or data storage service".
- **One request per voice-actor language.** Aliased `voiceActors(language: …)` fields in one query all returned the same language (ADR 0006 Learnings). Each language is its own request.
- **Our catalog data is kept permanently** ([ADR 0026](0026-keep-catalog-data.md)): refreshed on view after 7 days (1 day while airing or announced), deleted only on an adult flag or a takedown.
- **Today's import costs 1 request** (`ANILIST_ANIME_QUERY`, which already pulls `staff(perPage: 10)` only to find the original creators). The old site showed up to 25 characters with their Japanese voice actor and up to 25 staff (PARITY.md): one request.

Facts this record relies on and **could not check** (graphql.anilist.co is blocked from this session; the first slice runs the query live before merge, as OTA-215 did):

- `Media.characters` and `Media.staff` take `page`, `perPage` (assumed maximum 25 on connections; `Page` is 50, ADR 0008), `sort` (`ROLE`, `RELEVANCE`, `ID`, `FAVOURITES_DESC`) and `pageInfo { hasNextPage }`. `pageInfo.total` is not relied on.
- `CharacterEdge.role` is `MAIN | SUPPORTING | BACKGROUND`; `CharacterEdge.voiceActorRoles(language:, sort:)` gives `{ voiceActor, roleNotes, dubGroup }`.
- `StaffLanguage` has 10 values: `JAPANESE, ENGLISH, KOREAN, ITALIAN, SPANISH, PORTUGUESE, FRENCH, GERMAN, HEBREW, HUNGARIAN`.
- Cast sizes (unmeasured, to be recorded with the fixtures): a one-cour TV show has 15 to 40 characters and 30 to 120 staff credits; One Piece has several hundred of each.

### Requirements

Functional:

1. A visitor sees an anime's characters, each with role, name, native name, image and AniList favourites, paired with that character's voice actors in one language, filtered by role and sorted by role or by favourites, page by page.
2. A visitor sees the staff grouped by role, each person once per group with every credited variant of that role, page by page.
3. Every answer says its source and fetch time; characters and people carry the source's id, so a character or person page and our own favourites can attach to them later.

Non-functional, with numbers:

1. **Quota.** Importing an anime still costs exactly 1 AniList request. The first Cast tab view of an anime costs **1 request** when its cast and staff fit in one page each (25 + 25), the old site's cost. Larger casts cost one more request per further page of 25, in the background, never in front of a visitor. Each further language costs one request per page, only when somebody picks it.
2. **Latency.** A stored cast is answered from PostgreSQL alone, 0 source calls, target **p95 50 ms** (as ADR 0008 and 0016). A cold first page waits for one AniList call: typically under 2 s, at worst 4 s queue + 8 s timeout, then 503.
3. **Bounded cost.** At most **200 pages (5,000 entries)** per anime and part (a runaway guard, not a product cap: Farouk, 2026-12-19, wants the whole cast) (one language's characters, or the staff). Background cast fetches send at most **10 requests per minute** (a third of today's limit) and only through free slots. Synchronous cold fetches are capped at 3 per minute site-wide and 3 per visitor burst.
4. **Availability.** With AniList down, every stored cast answers 200 whatever its age; with AniList switched off it answers `unavailable` and nothing stored is lost.
5. **Lifetime.** Credits (an anime's links to characters and people) never outlive their anime (cascade on an adult flag or a takedown). Characters and people are kept for good, shared by every anime that lists them, and removed only by a takedown.

**Consistency or availability: availability.** A favourite count a week old, or a character added upstream yesterday, harms nobody; a tab waiting on AniList does. Stored credits are served at once and refreshed in the background.

1. **Normalized permanent tables, fetched on the first Cast tab view (chosen, 2026-12-19, [ADR 0026](0026-keep-catalog-data.md)).** `character` and `person` (one row per AniList id, shared by every anime), the credits `anime_character`, `character_voice` and `anime_staff`, and `anime_cast_fill` (one fill-state row per anime and part, `voices:<LANGUAGE>` or `staff`). Role filter, favourites sort and staff grouping are SQL over one anime's rows (at most 5,000 per part). Characters and people are kept for good: later character and person pages, and our own favourites, attach to them.
2. **~~Cast pages in their own cache table~~** (`anime_cast_page`, one JSON row per AniList answer page, the first version of this record). **Superseded 2026-12-19:** per-anime JSON copies of the same character can neither be kept for good as one character nor back character and person pages (ADR 0026).
3. **Fetch the cast at import.** Rejected: every import and every refresh would pay 1 + languages + further pages, which is ADR 0006's "3 to 6 requests per cold page", for a tab most visitors never open; the 3-per-minute import cap would become 9 to 18 requests per minute.
4. **Ask AniList to filter and sort** (`characters(role: MAIN, sort: FAVOURITES_DESC)`), one fetch per combination. Rejected: 4 role choices × 2 sorts multiply the requests of every language by 8, and with our own tables the filter and the sort are SQL.
5. **Jikan `/anime/{id}/characters`.** One unpaginated request returns every character with every language's voice actors. Rejected: it is MyAnimeList content obtained by scraping (ADR 0006 decision 3; OTA-92 allows Jikan only to fill core gaps), its favourites count a different user base (OTA-97 rule), and it was down for whole days during OTA-90 and OTA-220.
6. **Swap a whole new generation of credits at the end of a refresh** (write the new run beside the old one, flip a pointer). Truly atomic, but it doubles every credit row during a refresh and puts a generation in every key and every read. Rejected for the upsert and end-of-run sweep below, where readers see the old cast plus new arrivals, never fewer.

## Decision

`Character`, `Person`, `AnimeCharacter`, `CharacterVoice`, `AnimeStaff`, `AnimeCastFill` (new tables); `CharacterRef`, `PersonRef`, `CastCharacter`, `VoiceCredit`, `StaffCredit`, `FavouriteCount`, `AnimeCharactersPage`, `AnimeStaffPage` (shared-types). `Anime`, `AnimeIdentity`, `ImportLimits`/`VisitorBuckets`, `SourceBackoff` exist.

### API

Two stored-data routes, four segments, no clash with the existing ones. Any canonical or alias slug answers without a redirect, like `/franchise`. Neither moves `lastViewedAt` (only the page view does, OTA-173), and neither ever imports an anime.

`GET /anime/slugs/:slug/characters?language=&role=&sort=&cursor=&limit=`

- `language`: one of `VOICE_LANGUAGES`, default `JAPANESE`. `role`: `MAIN | SUPPORTING | BACKGROUND`, omitted = all. `sort`: `role` (default: role, then AniList's relevance order) or `favourites` (AniList favourites, descending, unknown last, then relevance). `limit`: 1 to 50, default 25. `cursor`: opaque `base64url("v1:" + offset)`, offset 0 to 4,999, not tied to the filters (the web restarts on any filter change).
- The only route that may call AniList synchronously: when the requested language has no fill row yet (see Fetching).

`GET /anime/slugs/:slug/staff?cursor=&limit=`

- `limit` 1 to 50, default 50; same cursor. Stored data only: when the staff part is missing, stale or incomplete it queues the filler and answers what it has with `state: 'filling'`.

Answers (both): 200 with `state`:

| `state` | Meaning |
|---|---|
| `complete` | Every AniList page of this part is stored. |
| `filling` | Pages are still coming (first fill, refresh in progress, or interrupted). What is stored is returned. |
| `truncated` | The 200-page guard was reached; AniList has more (never expected in practice). |
| `unavailable` | AniList is switched off: empty entries, nothing deleted. |

Errors: 400 `VALIDATION_FAILED` (any other value, malformed cursor); 404 `ANIME_NOT_FOUND` (unknown or removed slug, or no `anime` row: never imported); 503 `ANIME_SOURCES_UNAVAILABLE` (characters only: nothing stored for that language and AniList is down, cooling down or its queue is full); 429 `ANIME_CAST_VISITOR_LIMIT_REACHED` (`Retry-After` 1 to 40) and 429 `ANIME_CAST_LIMIT_REACHED` (`Retry-After: 20`), characters cold path only.

### Shared-types sketch

```ts
export const VOICE_LANGUAGES = ['JAPANESE', 'ENGLISH', 'KOREAN', 'ITALIAN', 'SPANISH',
  'PORTUGUESE', 'FRENCH', 'GERMAN', 'HEBREW', 'HUNGARIAN'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];
export const CHARACTER_ROLES = ['MAIN', 'SUPPORTING', 'BACKGROUND'] as const;
export type CharacterRole = (typeof CHARACTER_ROLES)[number];
export const CHARACTER_SORTS = ['role', 'favourites'] as const;
export type CharacterSort = (typeof CHARACTER_SORTS)[number];
export const CAST_MAX_LIMIT = 50;

/** One source's favourite count. Listed per source, never added together (ADR 0006 rule 7). */
export interface FavouriteCount {
  readonly source: AnimeDataSource;
  readonly count: number;
}

/** The same character on every anime: keyed by the source's id (a character page attaches here later). */
export interface CharacterRef {
  readonly anilistId: number;
  readonly name: string;
  readonly nativeName: string | null;
  readonly imageUrl: string | null;
  readonly favourites: readonly FavouriteCount[];
}

/** A voice actor or a staff member: one person, whatever they did. */
export interface PersonRef {
  readonly anilistId: number;
  readonly name: string;
  readonly nativeName: string | null;
  readonly imageUrl: string | null;
  readonly favourites: readonly FavouriteCount[];
}

export interface VoiceCredit {
  readonly person: PersonRef;
  /** AniList's roleNotes, e.g. "child". */
  readonly note: string | null;
  readonly dubGroup: string | null;
}

export interface CastCharacter {
  readonly character: CharacterRef;
  readonly role: CharacterRole;
  /** Empty: no voice actor listed in this language. */
  readonly voiceActors: readonly VoiceCredit[];
}

export type CastState = 'complete' | 'filling' | 'truncated' | 'unavailable';
/** unknown: never fetched; none: fetched, no voice actor at all (no dub listed). */
export type VoiceLanguageState = 'unknown' | 'filling' | 'available' | 'none';

export interface AnimeCharactersPage {
  readonly state: CastState;
  readonly language: VoiceLanguage;
  readonly languages: readonly {
    readonly language: VoiceLanguage;
    readonly state: VoiceLanguageState;
  }[];
  readonly entries: readonly CastCharacter[];
  readonly nextCursor: string | null;
  /** AniList, its characters page, and the part's fetch time (fill row `last_completed_at`, or `run_started_at` before the first completion); null when unavailable. */
  readonly attribution: AnimeAttribution | null;
}

export interface StaffCredit {
  readonly person: PersonRef;
  /** The role without its scope: "Episode Director" for "Episode Director (eps 1, 5)". */
  readonly group: string;
  /** Every AniList role string of this person in this group, in AniList's order. */
  readonly roles: readonly string[];
}

/** Entries come in group order; a group may continue on the next page. */
export interface AnimeStaffPage {
  readonly state: CastState;
  readonly entries: readonly StaffCredit[];
  readonly nextCursor: string | null;
  readonly attribution: AnimeAttribution | null;
}
```

Guards `isAnimeCharactersPage` and `isAnimeStaffPage` follow `isAnimeListPage` (bounded lengths, `<= CAST_MAX_LIMIT`). New error codes go in `API_ERROR_CODES`.

```prisma
// Declaration order is the sort order: ORDER BY role gives MAIN, SUPPORTING, BACKGROUND.
enum CharacterRole {
  MAIN
  SUPPORTING
  BACKGROUND
  @@map("character_role")
}
enum VoiceLanguage {
  JAPANESE ENGLISH KOREAN ITALIAN SPANISH PORTUGUESE FRENCH GERMAN HEBREW HUNGARIAN
  @@map("voice_language")
}
enum CastFillStatus {
  FILLING
  COMPLETE
  TRUNCATED
  @@map("cast_fill_status")
}

// One AniList character, shared by every anime that lists it. Kept for good (ADR 0026).
// name is null only on a takedown tombstone (CHECK): the AniList id stays, so no refresh brings it back.
model Character {
  id         String           @id @db.Uuid
  anilistId  Int              @unique @map("anilist_id")
  name       String?
  nativeName String?          @map("native_name")
  imageUrl   String?          @map("image_url")
  favourites Int?
  fetchedAt  DateTime         @map("fetched_at") @db.Timestamptz(3)
  removedAt  DateTime?        @map("removed_at") @db.Timestamptz(3)
  animeLinks AnimeCharacter[]
  @@map("character")
}

// A voice actor or a staff member: one AniList person, whatever they did. Same rules as Character.
model Person {
  id           String           @id @db.Uuid
  anilistId    Int              @unique @map("anilist_id")
  name         String?
  nativeName   String?          @map("native_name")
  imageUrl     String?          @map("image_url")
  favourites   Int?
  fetchedAt    DateTime         @map("fetched_at") @db.Timestamptz(3)
  removedAt    DateTime?        @map("removed_at") @db.Timestamptz(3)
  voiceCredits CharacterVoice[]
  staffCredits AnimeStaff[]
  @@map("person")
}

model AnimeCharacter {
  animeId     String           @map("anime_id") @db.Uuid
  anime       Anime            @relation(fields: [animeId], references: [id], onDelete: Cascade)
  characterId String           @map("character_id") @db.Uuid
  character   Character        @relation(fields: [characterId], references: [id], onDelete: Cascade)
  role        CharacterRole
  // AniList's order, (page - 1) * 25 + index, from the last page that listed it.
  position    Int
  // Fetch time of the last page that listed it; the end-of-run sweep deletes older links.
  seenAt      DateTime         @map("seen_at") @db.Timestamptz(3)
  voices      CharacterVoice[]
  @@id([animeId, characterId])
  @@index([animeId, role, position])
  @@index([characterId])
  @@map("anime_character")
}

model CharacterVoice {
  animeId     String         @map("anime_id") @db.Uuid
  characterId String         @map("character_id") @db.Uuid
  link        AnimeCharacter @relation(fields: [animeId, characterId], references: [animeId, characterId], onDelete: Cascade)
  language    VoiceLanguage
  personId    String         @map("person_id") @db.Uuid
  person      Person         @relation(fields: [personId], references: [id], onDelete: Cascade)
  note        String?        // AniList's roleNotes, e.g. "child"
  dubGroup    String?        @map("dub_group")
  position    Int            // AniList's order among this character's voices in this language
  seenAt      DateTime       @map("seen_at") @db.Timestamptz(3)
  @@id([animeId, characterId, language, personId])
  @@index([personId])
  @@map("character_voice")
}

model AnimeStaff {
  animeId   String   @map("anime_id") @db.Uuid
  anime     Anime    @relation(fields: [animeId], references: [id], onDelete: Cascade)
  personId  String   @map("person_id") @db.Uuid
  person    Person   @relation(fields: [personId], references: [id], onDelete: Cascade)
  role      String   // AniList's role string, raw: "Key Animation (eps 5, 9)"
  roleGroup String   @map("role_group") // the role without its trailing scope: "Key Animation"
  position  Int
  seenAt    DateTime @map("seen_at") @db.Timestamptz(3)
  @@id([animeId, personId, role])
  @@index([personId])
  @@map("anime_staff")
}

// Where one anime's part (`voices:<LANGUAGE>` or `staff`) stands. Survives restarts.
model AnimeCastFill {
  animeId         String         @map("anime_id") @db.Uuid
  anime           Anime          @relation(fields: [animeId], references: [id], onDelete: Cascade)
  part            String
  status          CastFillStatus
  nextPage        Int            @map("next_page")
  runStartedAt    DateTime       @map("run_started_at") @db.Timestamptz(3)
  lastCompletedAt DateTime?      @map("last_completed_at") @db.Timestamptz(3)
  // Credits stored at the last completion: this language's voices, or staff credits. 0 = no dub.
  entryCount      Int?           @map("entry_count")
  @@id([animeId, part])
  @@map("anime_cast_fill")
}
```

`Anime` gains `characterLinks`, `staffCredits` and `castFills`. CHECK constraints (hand-written migration, as ADR 0016): `part` is `staff` or `voices:` followed by one of the 10 languages (text, not two columns: a nullable language cannot sit in a primary key); `next_page BETWEEN 1 AND 201`; `position >= 0`; `favourites >= 0`; `entry_count >= 0`; on `character` and `person`, `name IS NOT NULL OR removed_at IS NOT NULL`. Text is bounded at 300 characters by the mapper. Ids come from the injected `Random`.

**Keys and indexes, by query.**

| Query | Served by |
|---|---|
| An anime's characters, role filter, role sort | `anime_character (anime_id, role, position)` range |
| Favourites sort | `anime_character` primary-key prefix `anime_id`, join `character` by primary key, sorted in PostgreSQL (at most 5,000 rows) |
| One language's voices for the at most 50 characters of a page | `character_voice` primary-key prefix `(anime_id, character_id)`, then `language` |
| Staff grouped | `anime_staff` primary-key prefix `anime_id` (at most 5,000 rows), grouped in SQL |
| Language states | `anime_cast_fill` primary-key prefix `anime_id` (at most 11 rows) |
| Upsert by AniList id | `character.anilist_id`, `person.anilist_id` unique |
| Later "appears in" pages, takedown cascades | `anime_character (character_id)`, `character_voice (person_id)`, `anime_staff (person_id)` |

No index on favourites: it lives on `character`, and one anime's set is bounded.

**Page transaction** (cold path and filler, one transaction per AniList page of 25):

1. **Guard first.** `UPDATE anime_cast_fill SET next_page = p + 1 WHERE anime_id = ? AND part = ? AND next_page = p`; page 1 of a new run instead upserts the row (status FILLING, `run_started_at` = now, `next_page` 2). 0 rows: another writer took this page, roll back. One atomic statement, no read-then-write.
2. **Characters and people**, one statement per table: `INSERT … ON CONFLICT (anilist_id) DO UPDATE SET … WHERE removed_at IS NULL RETURNING id, anilist_id`. A tombstone returns nothing, so its credits are skipped. Last writer wins on names, images and favourites; `fetched_at` says when.
3. **Credits**, one statement per table: `anime_character` then this language's `character_voice`, or `anime_staff`, with `position` and `seen_at` = the page's fetch time. A character listed twice in one run (AniList's order moved) keeps the later position.
4. **Last page** (no `hasNextPage`, or page 200): the sweep, in the same transaction. For `voices:L`: `DELETE FROM character_voice WHERE anime_id = ? AND language = L AND seen_at < run_started_at`, then `DELETE FROM anime_character WHERE anime_id = ? AND seen_at < run_started_at` (their voices in every language cascade; every language's run lists every character, since `voiceActorRoles(language:)` filters only the voices, slice 1 gate). For `staff`: `DELETE FROM anime_staff WHERE anime_id = ? AND seen_at < run_started_at`. Then status COMPLETE (TRUNCATED at page 200 with `hasNextPage`), `last_completed_at` = now, `entry_count` = the part's credits counted now.

So a refresh replaces an anime's links atomically at its end: while it runs, readers see the old credits plus the new ones, never fewer; its last page drops, in one transaction, what AniList no longer lists. `character` and `person` rows are never deleted by a refresh, a sweep or an anime's deletion, since other anime may use them and ADR 0026 keeps them. Only a takedown removes one (Removal).

**"No dub in this language"** is stored at completion: `voices:L` has `last_completed_at` set and `entry_count = 0`. No row is `unknown`; a row never completed is `filling`.

### Fetching

```mermaid
flowchart LR
  tab["Cast tab (server render)"] -->|"1. loadAnime (imports if needed, page view)"| api
  tab -->|"2. GET characters?language=JAPANESE"| api["CastService"]
  api -->|"fill rows + stored credits (SQL)"| db[("character, person, credits, anime_cast_fill")]
  api -->|"no page 1: tokens, then 1 visitor-priority call (characters p1 + staff p1)"| al["AniListAdapter.fetchCastPage (limiter)"]
  api -->|"missing / stale / unfinished pages"| filler["CastFiller (one part at a time, 1 request per 6 s, free slots only)"]
  filler --> al
  al -->|"page transaction: upserts, advance, sweep"| db
  tab -->|"3. GET staff (stored only)"| api
```

1. **Query.** `ANILIST_CAST_QUERY` (new, in `anilist.query.ts`): `Media(id, type: ANIME) { id isAdult siteUrl characters(page:, perPage: 25, sort: [ROLE, RELEVANCE, ID]) @include(if: $withCharacters) { pageInfo { hasNextPage } edges { role node { id name { full native } image { large } favourites } voiceActorRoles(language: $language, sort: [RELEVANCE, ID]) { roleNotes dubGroup voiceActor { id name { full native } image { large } favourites } } } } staff(page:, perPage: 25, sort: [RELEVANCE, ID]) @include(if: $withStaff) { pageInfo { hasNextPage } edges { role node { id name { full native } image { large } favourites } } } }`. One query constant, two `@include` switches; if the live check shows AniList does not honour `@include`, it becomes two constants. The core query is unchanged.
2. **Adapter.** `AniListAdapter.fetchCastPage(anilistId, request, wait)` (AniList-only, like `fetchRelations` and `fetchList`; does not check the kill switch). `wait: 'visitor'` uses the normal budget (4 s queue, 8 s timeout); `'background'` uses `maxQueueMs: 0`. An answer with GraphQL errors, no `Media`, or `isAdult` not exactly `false` is an `UnusableAnswerError` (never deletes anything: the core refresh owns adult removal, ADR 0008 owner decision 4). HTTP 404 means the anime is gone: the part is left as is and the core refresh decides.
3. **Mapper** (`anilist-cast.mapper.ts`, pure). An edge without a numeric id or a full name is dropped; a role outside the three is dropped (never guessed); images are kept only as `https` URLs (hotlinked, ADR 0006 decision 11); names and notes are trimmed and bounded (300 characters); favourites are non-negative integers or null; at most 5 voice actors per character and language. Character descriptions, alternative names and `alternativeSpoiler` names are never fetched.
4. **Cold path (characters only).** When `voices:<language>` has no fill row (never fetched), the request takes the caller's visitor token, then the global cast token (ADR 0019 items 9 and 10, refunds included: both come back when the fetch was refused before sending), then makes one shared (single-flight per anime and language) visitor-priority call. For `JAPANESE` with no `staff` fill row, the same call carries staff page 1 (`withStaff: true`): the default Cast tab costs 1 request. Both pages are written (page transaction, Storage), the rest is queued, and the request answers from the stored page 1. Limits: global burst 6, one token back per 20 s (3 per minute, as imports); visitor burst 3, one back per 40 s. An `open` caller skips the visitor bucket (ADR 0019 item 11).
5. **CastFiller** (the walker's pattern, ADR 0008 item 3). One per process, one part at a time, a queue of at most 100 `(animeId, part)` keys (a key already queued is ignored; beyond 100 it is dropped and logged once per minute), a stop flag set at module destroy. For a part it reads the fill row: a COMPLETE or TRUNCATED part whose `last_completed_at` is older than `refreshTtlMs(anime status)` starts a new run at page 1; a FILLING part resumes at `next_page`, or restarts at page 1 when its run started more than 1 hour ago (an old run's sweep would drop characters AniList's order moved onto pages already fetched). It goes on while `hasNextPage` is true and the page is below 200, each page in its own page transaction. It waits at least 6 s between its own requests (injected `Clock`/`Sleep`) and takes only a free slot (`maxQueueMs: 0`). It stops the part, to be re-queued by a later read, on "queue full", cool-down, kill switch off or shutdown; an unusable answer backs the part off through `SourceBackoff` (new key kind `cast`, graduated 1 h to 7 days). The fill state lives in `anime_cast_fill`, so a restart loses only the queue: the next read re-queues and the run resumes where it stopped.
6. **Reads queue work.** A read of a part queues the filler when its row is FILLING or its last completion is older than `refreshTtlMs(anime status)` (7 days, 1 day while airing), unless the part is backed off. Queuing costs no token (as the franchise walk); the queue size and the filler's pace bound what a crawler can spend.
7. **State**, from the fill row. `unavailable`: AniList switched off (checked first, rows kept). `complete` and `truncated`: the row's status. `filling`: status FILLING, or no row yet (staff). Language states for the switcher: no row `unknown`; never completed `filling`; `entry_count = 0` `none`; otherwise `available`, also while a refresh runs.


### Read path (SQL, `apps/api/src/anime/cast/cast.queries.ts`)

Filters and sorts run in PostgreSQL; pure functions map rows to the DTOs. Pagination stays the opaque offset cursor (`v1:` + offset, at most 4,999): one anime's part is at most 5,000 rows, so an offset costs milliseconds, while keyset would need a different cursor per sort over a nullable `favourites`. The cursor is opaque, so keyset can replace it without an API change.

- **Characters.** `SELECT … FROM anime_character ac JOIN character c ON c.id = ac.character_id WHERE ac.anime_id = $1 [AND ac.role = $2] ORDER BY ac.role, ac.position, c.anilist_id LIMIT $limit + 1 OFFSET $offset`; the favourites sort orders by `c.favourites DESC NULLS LAST, ac.position, c.anilist_id`. The extra row says whether there is a next page. Then one query for the page's voices: `character_voice WHERE anime_id = $1 AND character_id = ANY($ids) AND language = $L ORDER BY character_id, position`, joined to `person` (at most 5 per character, enforced by the mapper). A character with no row has no voice listed in that language.
- **Staff.** One query over the anime's `anime_staff` rows: one credit per `(person_id, role_group)` with `array_agg(role ORDER BY position)`, ordered by the fixed group list first (`array_position($fixed, role_group)`: Original Creator, Original Story, Director, Chief Director, Series Composition, Script, Character Design, Original Character Design, Music, Sound Director, Art Director, Chief Animation Director, Animation Director, Director of Photography, Theme Song Performance), then the other groups by their first position (`MIN(position) OVER (PARTITION BY role_group)`), then the person's first position in the group, then AniList id; `LIMIT`/`OFFSET` over the credits; the web groups consecutive entries. `role_group` is computed at write by a pure function (`cast/staff-group.ts`, trailing parenthetical scope removed, `/\s*\([^)]*\)$/`) and stored, so a person page can group the same way.
- **Languages.** `SELECT part, status, last_completed_at, entry_count FROM anime_cast_fill WHERE anime_id = $1` (at most 11 rows).

### Removal

- `ON DELETE CASCADE` from `anime` to `anime_character` (and through it `character_voice`), `anime_staff` and `anime_cast_fill`: an adult flag or a takedown of an anime deletes its credits and fill state. Its characters and people stay (ADR 0026); they came only from non-adult answers (the adapter refuses `isAdult` not exactly false).
- Takedown of a character or a person (runbook in `docs/deploy.md`): the row becomes a tombstone holding only its AniList id (`removed_at` set; name, native name, image and favourites nulled) and its credits are deleted; the upsert's `WHERE removed_at IS NULL` keeps any later refresh from bringing it back. Same pattern as `anime_identity.removed_at` (ADR 0007).
- No purge (ADR 0026). The "AniList refuses us" runbook deletes the `person`, `character` and `anime_cast_fill` rows; every credit goes by cascade.
- Kill switch off: no fetch, no queue, `state: 'unavailable'`, rows kept; switching it back on restores them.

### Web (OTA-106)

- **Loaders** in `src/anime/data.ts`: `loadAnimeCharacters(slug, { language, role, sort, cursor, limit })` (15 s timeout and `clientIp`, since it can call AniList, ADR 0019) and `loadAnimeStaff(slug, { cursor, limit })` (2 s, stored only), both with their guards (a drifted body is an `invalid_response`, which hides the section, never the page).
- **The tab** is a Server Component. It awaits `loadAnime(slug)` first (the layout's cached call: it imports on a first visit and counts the page view), then characters, then staff, so staff reads what the characters call just stored. Filters live in the URL: `?lang=ja|en|ko|it|es|pt|fr|de|he|hu&role=main|supporting|background&sort=favourites&shown=N`. The switcher, filter and sort are links (soft navigations, no client fetching). The canonical URL stays the bare tab URL.
- **Remembered language**: a preference cookie (`ol_cast_lang`, one year, `SameSite=Lax`, `Secure`, no personal data) written by a small client island when the visitor picks a language; a `lang` in the URL wins over it. The tab is already dynamic (it reads the client IP), so reading a cookie costs nothing; the root layout still reads none (ADR 0017).
- **Incremental loading** uses the season grid's pattern (`collectGridPages`, `apps/web/src/browse/anime-grid.ts`): "Show more" links to `?shown=N+25`, the server walks the cursors and renders the first N, without JavaScript. Duplicates across pages are dropped by character id. When OTA-184 slice 2b (TanStack Query) has merged, this can become an infinite query behind a route handler without changing the API.
- **States**: whole tab `unavailable` → "Cast information is unavailable right now"; no characters and `complete` → "No characters listed on AniList yet"; language `none` → "No <language> dub listed on AniList" with the characters still shown; a character with no voice actor in the language → "No <language> voice listed"; `filling` → the entries so far and "More cast members are on their way; refresh in a moment" (no polling, ADR 0017); `truncated` → "Showing the first 5,000; full cast on AniList" with the attribution link. Missing images use the existing initials fallback. **Spoilers**: AniList flags no cast member as a spoiler for a given anime; its only flag is `alternativeSpoiler` names, which are never fetched, so there is nothing to hide and the tab ignores the spoiler toggle.

### Deep dives (the non-functional requirements above)

- **Quota (1).** Per opened anime, AniList requests by cast size, Japanese, with P = ceil(characters / 25) and S = ceil(staff / 25), each capped at 200:

  | Anime (sizes assumed, unmeasured) | Synchronous | Background | First fill time at 1 per 6 s |
  |---|---|---|---|
  | Short show, ≤ 25 characters, ≤ 25 staff | 1 | 0 | none |
  | One-cour show, 40 characters, 100 staff | 1 | (P − 1) + (S − 1) = 1 + 3 = 4 | about 25 s |
  | One Piece (whole cast, assumption: about 1,500 characters and 1,000 staff) | 1 | 59 + 39 = 98 | about 10 min |
  | Each further language | 1 | P − 1 | |

  Refreshes repeat the same counts in the background, once per TTL and only for a cast that is read. Upper bounds whatever the traffic: synchronous 3 per minute sustained (4,320 a day, 10 % of the budget), background 10 per minute (14,400 a day, 33 %). Realistic load is a few requests per anime whose Cast tab is opened, per week.
- **Latency (2).** Warm: slug to identity to anime (the existing lookups, 2 to 3 primary-key reads), one fill-row read (at most 11 rows), one characters query (an index range for the role sort; for the favourites sort a join and an in-database sort of at most 5,000 rows, about 1,500 for One Piece, a few ms), one voices query by primary-key prefix for at most 50 characters. No JSON parsing. Cold: one AniList call on the visitor budget. The filler never sits in front of a visitor: it takes free slots only, so a visitor waits at most one slot (2 s) behind it.
- **Bounded cost (3).** Rows per opened one-cour anime, Japanese: about 40 `anime_character`, 50 `character_voice`, 100 `anime_staff`, at most 11 fill rows, and about 140 `character`/`person` rows shared with other anime. Assumption (unmeasured): 3,000 anime with an opened Cast tab at about 100 B per credit row is about 600,000 rows, about 60 MB; characters and people grow towards AniList's totals (assumed about 150,000 and 100,000, about 300 B each, about 75 MB). Under 1 GB even at the full catalogue. A page write is 4 to 6 statements of at most 150 rows each.
- **Availability (4).** A stored cast is served whatever its age while AniList is down. A failed background fetch starts the limiter's cool-down and leaves the rows; an interrupted run keeps serving the old credits plus what it added.
- **Lifetime (5).** Credits cascade with their anime; characters and people are kept for good, takedowns leave tombstones.

### Farouk's answers (2026-12-19)

- Full plan, not a lighter first-25 version.
- The language switcher offers all 10 AniList languages; the chosen one is remembered with a preference cookie.
- No product cap on cast size: the whole cast is fetched. 200 pages per part stays only as a runaway guard.
- Later the same day (ADR 0026): keep everything for good. Characters and people get their own tables, with their links to each anime, so queries are plain SQL, later character and person pages build on them, and we depend less and less on AniList; a view re-checks what is past its lifetime. He accepted the AniList terms risk explicitly. Our own favourites stay deferred.

- **Shared models are tables now.** `character` and `person` rows carry AniList's id and are the same on every anime: later character and person pages and our own favourites attach to them. A person page built from our tables lists only the anime visitors opened; its ticket decides whether to fetch `Character(id)` / `Staff(id)` to complete it (descriptions, every work) into new columns of the same rows.
- **Deferred, on purpose:** our own favourites (a member table with a foreign key to `character` or `person`; the DTO's per-source `favourites` list takes a second entry without a breaking change), character and person pages, descriptions and alternative names, a staff role filter, knowing which dub languages exist before a visitor asks, any Jikan fallback.
- **Too simple, on purpose:**
  - AniList's order can move during a run: a character moved onto a page already fetched is not seen, and the end-of-run sweep drops its credit until the next refresh. Bounded by the 1-hour restart rule.
  - During a refresh, readers see old and new credits together and positions can tie (ties broken by AniList id); a favourites sort or role filter can reorder between two "Show more" presses. The web drops duplicates by id.
  - While a language fills, characters already stored by another language show "no voice listed" until its pages reach them; the state says `filling`.
  - A character's names, image and favourites refresh only when an anime that lists it refreshes its cast.
  - The language switcher cannot know which dubs exist until each language is fetched once (`unknown`); each first click costs one cold token and one AniList request.
  - Filler queue, single-flight and buckets are in memory, per process (one Railway instance, ADR 0009). A second instance doubles the limits; the fill-row guard still keeps two writers off the same page.
  - Queuing costs no token, so a crawler opening staff routes of stored anime can keep the filler busy at 10 requests per minute. Same trade-off as the franchise walk; revisit with ADR 0019's options if the queue-full warning appears next to real traffic.
- **Too complicated?** Six tables for one tab, against one in the first version: paid for by the owner's goal (characters and people stored once, for good, for their later pages) and by plain SQL filters. Not built: a generation swap, a scheduler, a warm-up at import, an in-memory layer, totals, an orphan sweep (orphans are kept on purpose).
- **Fixtures cannot prove the query** (a field or argument AniList rejects fails the whole query while fixture tests stay green); the slice 1 gate ran it live. Recorded fixtures: Attack on Titan (page 1 with staff), Frieren (English), One Piece (page 2, `hasNextPage`) and a character with no voice actor.
- ADR 0006's Consequences line "a cold page costs one main AniList query, one per voice-actor language … 3 to 6 requests" no longer holds: a cold anime page costs 1, and the Cast tab 1 more on its first view.

Each is one PR under about 400 lines, in this order. "Part of OTA-104" until slice 6 closes it; slices 7 and 8 are OTA-106.

1. **AniList cast fetch.** Done (#190): `ANILIST_CAST_QUERY`, `anilist-cast.mapper.ts`, `fetchCastPage`, fixtures, live gate passed.
2. **Keep catalog data** ([ADR 0026](0026-keep-catalog-data.md); builder, security-reviewer for the workflow change). Purge code removed, backups include catalog tables, runbook in `docs/deploy.md`, ADR pointers. Lands **before** slice 3, so the cast tables are permanent from their first row and no purge code is written for them.
3. **Cast tables and writer** (builder + db-migration-checker). `schema.prisma` (3 enums, 6 models, `Anime` relations), migration `<ts>_cast_tables` with the CHECKs, `cast/staff-group.ts` (pure), `cast/cast.writer.ts` (page transaction: guard, upserts, sweep, completion). Integration tests: page 1 creates the fill row; a page written twice is refused by the guard; a character shared by two anime is one row; a refresh that drops a character deletes its credit, not the character; the `voices:ENGLISH` sweep keeps the Japanese voices of listed characters; `entry_count = 0` for a language with no voices; `truncated` at page 200; a tombstone is not revived; an anime's deletion cascades its credits and fill rows and keeps characters and people. Split 3a (schema, migration) / 3b (writer) if over 400 lines.
4. **Read model** (builder). `packages/shared-types/src/anime.ts` (DTOs above, guards, error codes), `cast/cast.queries.ts`, `cast/cast-state.ts`, `cast/cast-cursor.ts`. Integration tests on Postgres: empty cast, one character, exactly 25 / 26 / 5,000 credits, offset at the end and past it, limit 1 and 50, role filter with no match, favourites ties and nulls last, a character with no voice in the language, same person in Director and Storyboard, scoped roles merged, unknown group ordering, language `none` / `unknown` / `filling` / `available` during a refresh. Pure tests for state and cursor.
5. **Fetching** (builder; split 5a/5b if over 400 lines). `cast/cast-limits.ts` (global bucket + `VisitorBuckets` "cast"), `cast/cast-filler.service.ts`, `cast/cast.service.ts`, `source-backoff.ts` (key kind `cast`), module wiring. Integration tests with a fake adapter and injected clock: cold page 1 then background fill in order; the Japanese cold call carries staff page 1; two concurrent cold requests make one call; visitor and global 429 with refunds; AniList down with rows (200) and without (503); kill switch (`unavailable`, rows kept); stale part re-queued; resume at `next_page` after a restart; restart at page 1 after an hour; queue limit 100; pace of 6 s; shutdown stops after the request in flight.
6. **Routes** (builder; security-reviewer, new public input). `anime.controller.ts` (two routes before `:idSource/:externalId`), DTO validation classes, `anime.openapi.ts`. Tests: every 400, unknown and removed slug 404, never-imported anime 404, alias slug answers without redirect, no `lastViewedAt` write, OpenAPI spec. Closes OTA-104.
7. **Cast tab, data first** (ui-builder). `src/anime/data.ts` (two loaders), `app/anime/[slug]/cast/page.tsx`, `tab-page.tsx` (route `cast` to its loader), new `src/anime/cast/` components (character + voice actor pair, staff groups, language/role/sort links, states), `?shown=` incremental loading, plain layout using the existing tokens. Tests: URL parameter parsing (unknown `lang` falls back), each state, no-voice character, pairing, grouping, dedupe across pages, a drifted body hides only the section.
8. **Remembered language and design pass** (ui-builder, after OTA-105's mockups). Language cookie island and its server read, privacy-policy line for the preference cookie, visual polish from the mockups; optionally the TanStack infinite query once OTA-184 2b has merged.

## Learnings

- 2026-12-19, slice 1 gate passed: `ANILIST_CAST_QUERY` ran live against graphql.anilist.co (Attack on Titan, 16498) and answered 200 with no `errors`. `@include` drops the unasked part; `perPage: 50` silently returns 25, so 25 is the real page size and the request counts above stand; `ENGLISH`, `FRENCH`, `PORTUGUESE`, `KOREAN`, `HEBREW` and `HUNGARIAN` are accepted (AoT has no Hebrew or Hungarian voice actors, which answers an empty list per character, the `none` case). A one-cour first page already fills 25 characters and 25 staff with `hasNextPage: true`.
- 2026-12-19, storage changed before slice 2 was built: the owner moved catalog data to permanent storage (ADR 0026), so the per-anime JSON page cache became normalized permanent tables with a stored fill state. Cheap to change because only the fetch and mapper (slice 1) existed.
