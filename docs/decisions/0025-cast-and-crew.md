# 0025: Cast and crew: AniList cast pages cached per anime, fetched on first Cast tab view

Status: accepted (2026-12-19, OTA-104; web tab OTA-106, design OTA-105). Builds on [ADR 0006](0006-anime-data-sources.md) (AniList primary, 30-day purge, one AniList limiter), [ADR 0008](0008-franchise-chain.md) (background walker, stored-only reads), [ADR 0016](0016-catalog-lists.md) (one row per AniList result page, offset cursor) and [ADR 0019](0019-internal-api-key-and-visitor-import-limit.md) (per-visitor buckets).

## Context

The anime page's Cast & Crew tab is a "Coming soon" placeholder (`apps/web/app/anime/[slug]/tab-page.tsx`). OTA-104 asks for the data: characters with their role, image, names and favourites; their voice actors per language (Japanese, English, French, Spanish, German…); staff grouped by role; favourite counts with their source; a paginated endpoint filtered by language and role. OTA-106 builds the tab: characters paired with voice actors, a remembered language switcher with the language in the URL, a role filter, a favourites sort, staff grouped by role, incremental loading for large casts, empty and spoiler states. Farouk wants working data first and design polish later, so the contract the web reads must be small and stable.

Constraints:

- **AniList is the only source** for characters, voice actors, staff and their favourites (ADR 0006 coverage table; favourites from AniList only, OTA-97). Its limit is degraded to **30 requests per minute** for the whole site (one slot every 2 s, 43,200 a day), shared by imports, refreshes, franchise walks and list pages. Terms: no "mass collection", no "backup or data storage service".
- **One request per voice-actor language.** Aliased `voiceActors(language: …)` fields in one query all returned the same language (ADR 0006 Learnings). Each language is its own request.
- **Our anime data is a cache**: refreshed after 7 days (1 day while airing or announced), deleted 30 days after the last page view, deleted at once on an adult flag or a takedown (ADR 0006 decision 10).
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
4. **Availability.** With AniList down or switched off, every cast fetched in the last 30 days still answers 200; nothing stored is lost by a switch-off.
5. **Lifetime.** Cast data never outlives its anime (cascade on purge, adult flag and takedown) and is deleted when not refreshed for 30 days.

**Consistency or availability: availability.** A favourite count a week old, or a character added upstream yesterday, harms nobody; a tab waiting on AniList does. Stored pages are served at once and refreshed in the background.

## Options

1. **Cast pages in their own cache table, one row per AniList answer, fetched on the first Cast tab view (chosen).** `anime_cast_page`, keyed by anime, part (`voices:<LANGUAGE>` or `staff`) and AniList page. ADR 0016's shape, already proven here. Filters, sorts and cursors are computed at read time over the part's stored pages (at most 5,000 entries, usually under 100).
2. **Fetch the cast at import, as JSON columns on `anime_source_snapshot`.** Rejected: every import and every refresh would pay 1 + languages + further pages, which is ADR 0006's "3 to 6 requests per cold page", for a tab most visitors never open; the 3-per-minute import cap would become 9 to 18 requests per minute. A whole One Piece cast in one JSON value is also read in full by every overview page.
3. **Normalized tables: `character`, `person`, `anime_character`, `anime_voice_credit`, `anime_staff_credit`.** Matches "shared models" literally and makes role filters and favourite sorts plain SQL. Rejected for now: five tables, an upsert per credit, a "not seen in this refresh" delete per part, an orphan sweep for characters and people, for a few thousand entries at most per read, which a pure function handles in memory. It also does not deliver the later character page: that page needs the character's description and every work it appears in, which only a `Character(id)` query gives; built from our cache it would list only the anime visitors happened to open. The character and person page ticket owns that query, its cache and the decision to normalize.
4. **Ask AniList to filter and sort** (`characters(role: MAIN, sort: FAVOURITES_DESC)`), one cache key per combination. Rejected: 4 role choices × 2 sorts multiply the requests and rows of every language by 8 to save sorting a few thousand entries in memory.
5. **Jikan `/anime/{id}/characters`.** One unpaginated request returns every character with every language's voice actors. Rejected: it is MyAnimeList content obtained by scraping (ADR 0006 decision 3; OTA-92 allows Jikan only to fill core gaps), its favourites count a different user base (OTA-97 rule), and it was down for whole days during OTA-90 and OTA-220.

## Decision

### Core entities

`AnimeCastPage` (new table), `CharacterRef`, `PersonRef`, `CastCharacter`, `VoiceCredit`, `StaffCredit`, `FavouriteCount`, `AnimeCharactersPage`, `AnimeStaffPage` (shared-types). `Anime`, `AnimeIdentity`, `ImportLimits`/`VisitorBuckets`, `SourceBackoff` exist.

### API

Two stored-data routes, four segments, no clash with the existing ones. Any canonical or alias slug answers without a redirect, like `/franchise`. Neither moves `lastViewedAt` (only the page view does, OTA-173), and neither ever imports an anime.

`GET /anime/slugs/:slug/characters?language=&role=&sort=&cursor=&limit=`

- `language`: one of `VOICE_LANGUAGES`, default `JAPANESE`. `role`: `MAIN | SUPPORTING | BACKGROUND`, omitted = all. `sort`: `role` (default: role, then AniList's relevance order) or `favourites` (AniList favourites, descending, unknown last, then relevance). `limit`: 1 to 50, default 25. `cursor`: opaque `base64url("v1:" + offset)`, offset 0 to 4,999, not tied to the filters (the web restarts on any filter change).
- The only route that may call AniList synchronously: when the requested language has no stored page 1 (see Fetching).

`GET /anime/slugs/:slug/staff?cursor=&limit=`

- `limit` 1 to 50, default 50; same cursor. Stored data only: when the staff part is missing, stale or incomplete it queues the filler and answers what it has with `state: 'filling'`.

Answers (both): 200 with `state`:

| `state` | Meaning |
|---|---|
| `complete` | Every AniList page of this part is stored. |
| `filling` | Pages are still coming (first fill, refresh in progress, or interrupted). What is stored is returned. |
| `truncated` | The 200-page guard was reached; AniList has more (never expected in practice). |
| `unavailable` | AniList is switched off: empty entries, nothing deleted. |

Errors: 400 `VALIDATION_FAILED` (any other value, malformed cursor); 404 `ANIME_NOT_FOUND` (unknown or removed slug, or no `anime` row: purged, never imported); 503 `ANIME_SOURCES_UNAVAILABLE` (characters only: nothing stored for that language and AniList is down, cooling down or its queue is full); 429 `ANIME_CAST_VISITOR_LIMIT_REACHED` (`Retry-After` 1 to 40) and 429 `ANIME_CAST_LIMIT_REACHED` (`Retry-After: 20`), characters cold path only.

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
  /** AniList, its characters page, and the oldest stored page's fetch time; null when unavailable. */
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

### Storage

```prisma
// One AniList answer page of an anime's cast (ADR 0025): up to 25 characters with one
// language's voice actors ("voices:JAPANESE"), or up to 25 staff credits ("staff").
// Deleted with the anime, and when not refreshed for 30 days. A row whose JSON no longer
// validates counts as missing.
model AnimeCastPage {
  animeId     String   @map("anime_id") @db.Uuid
  anime       Anime    @relation(fields: [animeId], references: [id], onDelete: Cascade)
  part        String
  page        Int
  fetchedAt   DateTime @map("fetched_at") @db.Timestamptz(3)
  hasNextPage Boolean  @map("has_next_page")
  // Voice credits in this page; 0 for staff. Lets the language switcher's states be read without the JSON.
  voiceCount  Int      @map("voice_count")
  entries     Json

  @@id([animeId, part, page])
  @@map("anime_cast_page")
}
```

CHECK constraints (hand-written migration, as ADR 0016): `page BETWEEN 1 AND 200`; `part` is `staff` or `voices:` followed by one of the 10 languages; `voice_count >= 0`. No extra index: reads are by primary-key prefix `(anime_id, part)`; the daily purge scans a table of tens of thousands of rows at most. `part` is text, not two columns, for ADR 0016's reason (a nullable language in a primary key). Stored entries are the slice-1 internal types as JSON, nested (`{ character: { anilistId, name, nativeName, imageUrl, favourites }, role, voices: [{ person, note, dubGroup }] }` and `{ person, role }`), so there is no second shape to maintain, read through a validating row reader; the DTOs above are built at read time, so the stored shape can change without a data migration. `Anime` gains `castPages AnimeCastPage[]`.

### Fetching

```mermaid
flowchart LR
  tab["Cast tab (server render)"] -->|"1. loadAnime (imports if needed, page view)"| api
  tab -->|"2. GET characters?language=JAPANESE"| api["CastService"]
  api -->|"stored pages of voices:JAPANESE"| db[("anime_cast_page")]
  api -->|"no page 1: tokens, then 1 visitor-priority call (characters p1 + staff p1)"| al["AniListAdapter.fetchCastPage (limiter)"]
  api -->|"missing / stale / unfinished pages"| filler["CastFiller (one part at a time, 1 request per 6 s, free slots only)"]
  filler --> al
  al -->|"upsert page"| db
  tab -->|"3. GET staff (stored only)"| api
```

1. **Query.** `ANILIST_CAST_QUERY` (new, in `anilist.query.ts`): `Media(id, type: ANIME) { id isAdult siteUrl characters(page:, perPage: 25, sort: [ROLE, RELEVANCE, ID]) @include(if: $withCharacters) { pageInfo { hasNextPage } edges { role node { id name { full native } image { large } favourites } voiceActorRoles(language: $language, sort: [RELEVANCE, ID]) { roleNotes dubGroup voiceActor { id name { full native } image { large } favourites } } } } staff(page:, perPage: 25, sort: [RELEVANCE, ID]) @include(if: $withStaff) { pageInfo { hasNextPage } edges { role node { id name { full native } image { large } favourites } } } }`. One query constant, two `@include` switches; if the live check shows AniList does not honour `@include`, it becomes two constants. The core query is unchanged.
2. **Adapter.** `AniListAdapter.fetchCastPage(anilistId, request, wait)` (AniList-only, like `fetchRelations` and `fetchList`; does not check the kill switch). `wait: 'visitor'` uses the normal budget (4 s queue, 8 s timeout); `'background'` uses `maxQueueMs: 0`. An answer with GraphQL errors, no `Media`, or `isAdult` not exactly `false` is an `UnusableAnswerError` (never deletes anything: the core refresh owns adult removal, ADR 0008 owner decision 4). HTTP 404 means the anime is gone: the part is left as is and the core refresh decides.
3. **Mapper** (`anilist-cast.mapper.ts`, pure). An edge without a numeric id or a full name is dropped; a role outside the three is dropped (never guessed); images are kept only as `https` URLs (hotlinked, ADR 0006 decision 11); names and notes are trimmed and bounded (300 characters); favourites are non-negative integers or null; at most 5 voice actors per character and language. Character descriptions, alternative names and `alternativeSpoiler` names are never fetched.
4. **Cold path (characters only).** When `voices:<language>` has no stored page 1, the request takes the caller's visitor token, then the global cast token (ADR 0019 items 9 and 10, refunds included: both come back when the fetch was refused before sending), then makes one shared (single-flight per anime and language) visitor-priority call. For `JAPANESE` with no stored `staff` page 1, the same call carries staff page 1 (`withStaff: true`): the default Cast tab costs 1 request. Both pages are stored, the rest is queued, and the request answers from the stored page 1. Limits: global burst 6, one token back per 20 s (3 per minute, as imports); visitor burst 3, one back per 40 s. An `open` caller skips the visitor bucket (ADR 0019 item 11).
5. **CastFiller** (the walker's pattern, ADR 0008 item 3). One per process, one part at a time, a queue of at most 100 `(animeId, part)` keys (a key already queued is ignored; beyond 100 it is dropped and logged once per minute), a stop flag set at module destroy. For a part it fetches, in page order, the first page that is missing or stale, stores it, and goes on while `hasNextPage` is true and the page is below 200; at the end it deletes the part's pages above the last one AniList returned (a cast that shrank). It waits at least 6 s between its own requests (injected `Clock`/`Sleep`) and takes only a free slot (`maxQueueMs: 0`). It stops the part, to be re-queued by a later read, on "queue full", cool-down, kill switch off or shutdown; an unusable answer backs the part off through `SourceBackoff` (new key kind `cast`, graduated 1 h to 7 days). Fill state is never stored: it is derived from the rows, so a restart loses only the queue, and the next read re-queues.
6. **Reads queue work.** A read of a part queues the filler when page 1 is older than `refreshTtlMs(anime status)` (7 days, 1 day while airing), when the last stored page has `hasNextPage` and is below 200, or when a stored row fails validation, unless the part is backed off. Queuing costs no token (as the franchise walk); the queue size and the filler's pace bound what a crawler can spend.
7. **State.** `complete`: the last stored page has no next page and no queued work. `truncated`: page 200 has `hasNextPage`. `filling`: anything else with rows, or no rows yet (staff). `unavailable`: AniList switched off (checked first, rows kept). A language is `none` when its part is `complete` or `truncated` and has no voice actor at all.

### Read path (pure functions, `apps/api/src/anime/cast/`)

- **Characters.** Load the part's pages (one query, at most 200 rows), parse, dedupe by character id keeping the first position (AniList's order can shift between page fetches), filter by role, sort (role rank `MAIN < SUPPORTING < BACKGROUND` then position; or favourites descending, null last, then position), slice `offset .. offset + limit`. `nextCursor` is null at the end of the filtered list or at offset 5,000. Complexity: O(n log n) for n ≤ 5,000 entries of the part, plus parsing about 10 KB of JSON per stored page.
- **Staff.** Dedupe by (person id, role string). Group key: the role with a trailing parenthetical scope removed (`/\s*\([^)]*\)$/`), so "Key Animation (ep 3)" and "Key Animation (eps 5, 9)" share "Key Animation". One `StaffCredit` per (person, group), with every role string kept. Group order: a fixed list first (Original Creator, Original Story, Director, Chief Director, Series Composition, Script, Character Design, Original Character Design, Music, Sound Director, Art Director, Chief Animation Director, Animation Director, Director of Photography, Theme Song Performance), then the other groups by the first position at which they appear. Within a group: AniList's order. Paginated over the flattened, ordered credits; the web groups consecutive entries. O(m log m), m ≤ 5,000.
- **Languages.** One narrow query, `SELECT part, page, has_next_page, voice_count FROM anime_cast_page WHERE anime_id = ?` (no JSON), gives every language's state: no rows `unknown`; unfinished `filling`; finished with a total `voice_count` of 0 `none`; otherwise `available`.

### Purge and removal

- `ON DELETE CASCADE` from `anime`: the 30-day purge, an adult flag and a takedown delete the cast with the anime.
- The daily `AnimePurgeScheduler` also deletes `anime_cast_page` rows with `fetched_at` older than 30 days (listed anime are never purged, ADR 0022, but their unread cast still expires).
- The ADR 0016 "AniList refuses us" runbook gains `DELETE FROM "anime_cast_page";`.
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
- **Latency (2).** Warm: slug to identity to anime (the existing lookups, 2 to 3 primary-key reads), one `(anime_id, part)` range read of usually 1 to 4 rows, about 60 for One Piece (about 10 KB each), one narrow read for the language states, then in-memory work on at most 5,000 entries (usually under 100). Cold: one AniList call on the visitor budget. The filler never sits in front of a visitor: it takes free slots only, so a visitor waits at most one slot (2 s) behind it, as behind a franchise walk.
- **Bounded cost (3).** Rows: a typical opened anime holds 2 to 6 rows (Japanese pages, staff pages, maybe English), One Piece about 60 per part. Assumption: 3,000 cached anime, half of them with an opened Cast tab, 5 rows of about 10 KB each: 7,500 rows, about 75 MB. Worst case per anime: 11 parts × 20 pages = 220 rows, about 2 MB, reachable only by someone clicking all 10 languages of a huge cast, each language start paying a cold token.
- **Availability (4).** A stored part is served whatever its age while AniList is down; only the 30-day purge removes it. A failed background fetch starts the limiter's existing cool-down and leaves the old pages.
- **Lifetime (5).** Cascade plus the 30-day `fetched_at` purge; no row survives its anime.

### Farouk's answers (2026-12-19)

- Full plan, not a lighter first-25 version.
- The language switcher offers all 10 AniList languages; the chosen one is remembered with a preference cookie.
- No product cap on cast size: the whole cast is fetched. 200 pages per part stays only as a runaway guard.
- Not yet confirmed by Farouk: shared character and person models met at the type level only (`CharacterRef`, `PersonRef` with AniList ids, normalized tables when character and person pages come), and our own favourites deferred.

## Consequences

- **The criterion "models shared across anime" is met at the type level, not with tables.** `CharacterRef` and `PersonRef` are the same shape on every anime and carry AniList's id, which is what a later character page, person page or our own favourites attach to. The rows are stored per anime. A person page built today from our cache would list only the anime visitors opened, so that page needs its own `Character(id)` / `Staff(id)` query and cache, and its ticket decides on normalized tables (option 3). Farouk to confirm.
- **Deferred, on purpose:** our own favourites (a member table keyed on the AniList character or person id with no foreign key, so it survives the purge, like `anime_identity`; the DTO's per-source `favourites` list takes a second entry without a breaking change), character and person pages, character descriptions and alternative names, a staff role filter, detecting which dub languages exist before a visitor asks, and any Jikan fallback.
- **Too simple, on purpose:**
  - Every read parses all stored pages of the part (One Piece: about 60 rows, about 600 KB). Accepted for v1; if p95 suffers on the largest casts, read only the pages a role-sorted, unfiltered request needs.
  - While a part is `filling`, a favourites sort or a role filter can reorder between two "Show more" presses. The web drops duplicates by id; a skipped character appears on the next full load.
  - The language switcher cannot know which dubs exist until each language is fetched once (`unknown`). Each first click on a language costs one cold token and one AniList request; most anime will answer `none` for most languages.
  - Filler queue, single-flight and buckets are in memory, per process (one Railway instance, ADR 0009). A restart loses the queue; the next read re-queues. A second instance doubles the limits.
  - Queuing costs no token, so a crawler opening staff routes of stored anime can keep the filler busy at 10 requests per minute. Bounded, and the same trade-off as the franchise walk; revisit with ADR 0019's options if the queue-full warning appears next to real traffic.
- **Too complicated?** Not built: normalized tables, a fill-state table, a scheduler, a warm-up at import, an in-memory layer, totals. The one extra knob is the filler's 6 s pace, which is what keeps a 40-page cast from eating the AniList budget.
- **Fixtures cannot prove the query** (a field or argument AniList rejects fails the whole query while fixture tests stay green), hence the live run before slice 1 merges, and recorded fixtures for Attack on Titan (page 1 with staff), Frieren (English), One Piece (page 2, `hasNextPage`) and a character with no voice actor. Hand-built fixtures are marked as such in the fixtures README until recorded.
- ADR 0006's Consequences line "a cold page costs one main AniList query, one per voice-actor language … 3 to 6 requests" no longer holds: a cold anime page costs 1, and the Cast tab 1 more on its first view.

## Slices

Each is one PR under about 400 lines, in this order. "Part of OTA-104" until slice 5 closes it; slices 6 and 7 are OTA-106.

1. **AniList cast fetch** (builder). `sources/anilist.query.ts` (`ANILIST_CAST_QUERY`, `CAST_PAGE_SIZE = 25`), new `sources/anilist-cast.mapper.ts`, `sources/anilist.adapter.ts` (`fetchCastPage`), fixtures + README. Tests: mapper spec (three roles, unknown role dropped, missing image, no voice actor, two voice actors with notes and dub group, over-long names, same person on two characters, staff role strings kept raw), adapter spec (variables, 404, GraphQL errors next to data, `isAdult` not false, `hasNextPage`, background `maxQueueMs: 0`). Gate: the query run once against graphql.anilist.co, and the four facts under Context confirmed or this record amended.
2. **Storage** (builder + db-migration-checker). `schema.prisma` (`AnimeCastPage`, `Anime.castPages`), migration `<ts>_anime_cast_page` with the CHECKs, `cast/cast.rows.ts` (to and from row, validating reader), 30-day purge in `AnimePurgeScheduler`. Tests: rows spec (invalid JSON is missing), integration: cascade on anime purge and on removal, 30-day purge, listed anime's cast still expires.
3. **Read model** (builder). `packages/shared-types/src/anime.ts` (DTOs above, guards, error codes), `cast/character-view.ts`, `cast/staff-groups.ts`, `cast/cast-state.ts`, `cast/cast-cursor.ts`. Pure-function tests: empty cast, one character, exactly 25 / 26 / 5,000 entries, cursor at the end and past it, limit 1 and 50, role filter with no match, favourites ties and nulls, duplicates across pages, same person in Director and Storyboard, scoped roles merged, unknown group ordering, language `none` vs `unknown` vs `filling`, `truncated` at page 20.
4. **Fetching** (builder; split 4a/4b if over 400 lines). `cast/cast-limits.ts` (global bucket + `VisitorBuckets` "cast"), `cast/cast-filler.service.ts`, `cast/cast.service.ts`, `source-backoff.ts` (key kind `cast`), module wiring. Integration tests with a fake adapter and injected clock: cold page 1 then background fill in order; Japanese cold call carries staff page 1; two concurrent cold requests make one call; visitor and global 429 with refunds; AniList down with pages stored (200, old pages) and with none (503); kill switch (`unavailable`, rows kept); stale page 1 re-queued; a cast that shrank deletes trailing pages; cap at 20 gives `truncated`; queue limit 100; pace of 6 s; shutdown stops after the request in flight.
5. **Routes** (builder; security-reviewer, new public input). `anime.controller.ts` (two routes before `:idSource/:externalId`), DTO validation classes, `anime.openapi.ts`. Tests: every 400, unknown and removed slug 404, purged anime 404, alias slug answers without redirect, no `lastViewedAt` write, OpenAPI spec. Closes OTA-104.
6. **Cast tab, data first** (ui-builder). `src/anime/data.ts` (two loaders), `app/anime/[slug]/cast/page.tsx`, `tab-page.tsx` (route `cast` to its loader), new `src/anime/cast/` components (character + voice actor pair, staff groups, language/role/sort links, states), `?shown=` incremental loading, plain layout using the existing tokens. Tests: URL parameter parsing (unknown `lang` falls back), each state, no-voice character, pairing, grouping, dedupe across pages, a drifted body hides only the section.
7. **Remembered language and design pass** (ui-builder, after OTA-105's mockups). Language cookie island and its server read, privacy-policy line for the preference cookie, visual polish from the mockups; optionally the TanStack infinite query once OTA-184 2b has merged.

## Learnings

- 2026-12-19, slice 1 gate passed: `ANILIST_CAST_QUERY` ran live against graphql.anilist.co (Attack on Titan, 16498) and answered 200 with no `errors`. `@include` drops the unasked part; `perPage: 50` silently returns 25, so 25 is the real page size and the request counts above stand; `ENGLISH`, `FRENCH`, `PORTUGUESE`, `KOREAN`, `HEBREW` and `HUNGARIAN` are accepted (AoT has no Hebrew or Hungarian voice actors, which answers an empty list per character, the `none` case). A one-cour first page already fills 25 characters and 25 staff with `hasNextPage: true`.
