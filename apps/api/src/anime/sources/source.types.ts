import type {
  AnimeDataSource,
  CharacterRole,
  VoiceLanguage,
  AnimeListEntry,
  AnimeFormat,
  AnimeIdSource,
  AnimeLink,
  AnimeSeason,
  AnimeSourceMaterial,
  AnimeStatus,
  AnimeStudio,
  AnimeTag,
  AnimeTrailer,
  PartialDate,
} from '@otakuleague/shared-types';

/** An anime as one source describes it, in our model. Null or empty: the source has no value. */
export interface AnimeSnapshot {
  /** Ids this source knows for the anime, its own first (AniList also gives the MAL id). */
  readonly ids: readonly AnimeRef[];
  /** The source's page for this anime, for attribution. */
  readonly sourceUrl: string;
  /** Adult (hentai) entries are never stored or shown (ADR 0006 update). */
  readonly adult: boolean;
  readonly titleRomaji: string | null;
  readonly titleEnglish: string | null;
  readonly titleNative: string | null;
  readonly synonyms: readonly string[];
  readonly format: AnimeFormat | null;
  readonly status: AnimeStatus | null;
  readonly startDate: PartialDate | null;
  readonly endDate: PartialDate | null;
  readonly season: AnimeSeason | null;
  readonly seasonYear: number | null;
  readonly episodes: number | null;
  readonly durationMinutes: number | null;
  readonly synopsis: string | null;
  readonly coverImageUrl: string | null;
  readonly bannerImageUrl: string | null;
  readonly trailer: AnimeTrailer | null;
  readonly genres: readonly string[];
  readonly tags: readonly AnimeTag[];
  readonly studios: readonly AnimeStudio[];
  readonly links: readonly AnimeLink[];
  readonly score: number | null;
  readonly scoredBy: number | null;
  readonly rank: number | null;
  readonly members: number | null;
  readonly nextEpisode: {
    readonly episode: number;
    readonly airingAt: Date;
  } | null;
  /** Original creators, in the source's order (see the AniList mapper for the roles). */
  readonly creators: readonly string[];
  readonly favourites: number | null;
  /** All-time rank among anime of the same format, by score and by popularity. */
  readonly rankRated: number | null;
  readonly rankPopular: number | null;
  /** Dominant colour of the cover, "#rrggbb". */
  readonly coverColor: string | null;
  /** What the anime adapts (OTA-215). */
  readonly sourceMaterial: AnimeSourceMaterial | null;
  /** Two upper-case letters. */
  readonly countryOfOrigin: string | null;
  /** Credited companies that are not animation studios. */
  readonly producers: readonly string[];
  /** Official hashtags, "#" first, at most 5. */
  readonly hashtags: readonly string[];
}

/** AniList MediaRelation, relationType version 2 (ADR 0008). */
export const MEDIA_RELATIONS = [
  'ADAPTATION',
  'PREQUEL',
  'SEQUEL',
  'PARENT',
  'SIDE_STORY',
  'CHARACTER',
  'SUMMARY',
  'ALTERNATIVE',
  'SPIN_OFF',
  'OTHER',
  'SOURCE',
  'COMPILATION',
  'CONTAINS',
] as const;
export type MediaRelation = (typeof MEDIA_RELATIONS)[number];

/** Formats only manga have: a source-material target of a relation. */
export const MANGA_FORMATS = ['MANGA', 'NOVEL', 'ONE_SHOT'] as const;
export type MangaFormat = (typeof MANGA_FORMATS)[number];

interface MediaSummaryFields {
  readonly anilistId: number;
  /** AniList has one MediaStatus enum for anime and manga. */
  readonly status: AnimeStatus | null;
  readonly startDate: PartialDate | null;
  readonly titleEnglish: string | null;
  readonly titleRomaji: string | null;
  readonly coverImageUrl: string | null;
}

interface AnimeKind {
  readonly mediaType: 'ANIME';
  readonly format: AnimeFormat | null;
}

/** The few fields the franchise views need about one AniList entry (ADR 0008). */
export type MediaSummary = MediaSummaryFields &
  (
    | AnimeKind
    | { readonly mediaType: 'MANGA'; readonly format: MangaFormat | null }
  );

export interface RelationEdge {
  readonly relation: MediaRelation;
  readonly target: MediaSummary;
}

/** One walked anime: its summary and its relations. Adult entries are already dropped. */
export interface RelationNode extends MediaSummaryFields, AnimeKind {
  readonly edges: readonly RelationEdge[];
}

/** A list card as AniList describes it: the shared entry before our slug is joined. */
export type ListedAnime = Omit<AnimeListEntry, 'slug' | 'imported'>;

/** One block of a catalog list (ADR 0016). Adult entries are already dropped. */
export interface ListBlock {
  readonly entries: readonly ListedAnime[];
  readonly hasNextPage: boolean;
}

export interface AnimeRef {
  readonly source: AnimeIdSource;
  readonly externalId: number;
}

export type SourceResult =
  | { readonly kind: 'found'; readonly snapshot: AnimeSnapshot }
  | { readonly kind: 'not_found' };

/** The source is down, too slow, rate-limited past our patience, or answered something unusable. */
export class SourceUnavailableError extends Error {
  constructor(
    readonly source: AnimeDataSource,
    readonly reason: string,
    /** True when an earlier attempt of the same call already reached the source. */
    readonly requestSent = false,
  ) {
    super(`${source} unavailable: ${reason}`);
    this.name = 'SourceUnavailableError';
  }
}

/** The source answered, but nothing usable (e.g. no isAdult, oversized body): worth a backoff, not a retry. */
export class UnusableAnswerError extends SourceUnavailableError {
  constructor(source: AnimeDataSource, reason: string) {
    super(source, reason);
    this.name = 'UnusableAnswerError';
  }
}

/** requestJson (source-http.ts) refused the call: no free rate-limit slot in time. */
export const QUEUE_FULL_REASON = 'queue full';
/** requestJson refused the call: the source is in its cool-down after a failure. */
export const COOLING_DOWN_REASON = 'cooling down after a failure';
/** The import service did not ask: this entry is backed off after an unusable answer (ADR 0008). */
export const BACKED_OFF_REASON = 'backed off after an unusable answer';

/** The limiter's doing, not a failed answer: the list service neither logs nor delays a retry. */
export function isQuietReason(error: SourceUnavailableError): boolean {
  return (
    error.reason === QUEUE_FULL_REASON || error.reason === COOLING_DOWN_REASON
  );
}

/**
 * True only when no request left for this call (ADR 0019 item 10): queue full or cooling down
 * before the first attempt, or a backed-off entry. `requestSent` alone is not enough: a failure
 * after a real request (HTTP 5xx, timeout, non-JSON, unusable answer) leaves it false too.
 */
export function refusedBeforeSending(error: SourceUnavailableError): boolean {
  return (
    !error.requestSent &&
    (isQuietReason(error) || error.reason === BACKED_OFF_REASON)
  );
}

export type FetchPriority = 'interactive' | 'background';

/** One data source behind the common interface (ADR 0006 update). */
export abstract class AnimeSourceAdapter {
  abstract readonly source: AnimeDataSource;
  /** The namespace of this source's own ids: an anime is matched to its stored row by this id. */
  abstract readonly idSource: AnimeIdSource;
  /** Id namespaces this source can look an anime up by (its own first). */
  abstract readonly lookups: readonly AnimeIdSource[];
  /** True during a cool-down after a failure: background work skips the source. */
  abstract isDown(): boolean;
  /**
   * Throws SourceUnavailableError; never returns adult entries as anything but `adult: true`.
   * A `background` call takes only a free rate-limit slot, so it never queues ahead of a person.
   */
  abstract fetchAnime(
    ref: AnimeRef,
    priority?: FetchPriority,
  ): Promise<SourceResult>;
}

/** A character as AniList describes it (ADR 0025). */
export interface CharacterRef {
  readonly anilistId: number;
  readonly name: string;
  readonly nativeName: string | null;
  /** https image on AniList's CDN, hotlinked (ADR 0006 decision 11). */
  readonly imageUrl: string | null;
  readonly favourites: number | null;
}

/** A voice actor or staff member as AniList describes them. */
export type PersonRef = CharacterRef;

export interface VoiceCredit {
  readonly person: PersonRef;
  /** AniList's roleNotes, e.g. "child". */
  readonly note: string | null;
  readonly dubGroup: string | null;
}

export interface CastCharacter {
  readonly character: CharacterRef;
  readonly role: CharacterRole;
  /** In AniList's order, at most 5; empty when no voice actor is listed in the language. */
  readonly voices: readonly VoiceCredit[];
}

export interface StaffCredit {
  readonly person: PersonRef;
  /** AniList's role string, raw ("Episode Director (eps 1, 5)"). */
  readonly role: string;
}

/** One AniList answer page, in AniList's order. */
export interface CastBlock<Entry> {
  readonly entries: readonly Entry[];
  readonly hasNextPage: boolean;
}

/** What one cast request asks for (ADR 0025): a page of characters and/or of staff. */
export interface CastRequest {
  /** 1-based; applies to both parts when both are asked. */
  readonly page: number;
  readonly language: VoiceLanguage;
  readonly withCharacters: boolean;
  readonly withStaff: boolean;
}

/** Each part is null when it was not asked for. */
export interface CastPage {
  /** The anime's AniList page (https anilist.co), null when AniList sent none usable. */
  readonly siteUrl: string | null;
  readonly characters: CastBlock<CastCharacter> | null;
  readonly staff: CastBlock<StaffCredit> | null;
}

export type CastResult =
  | { readonly kind: 'found'; readonly page: CastPage }
  | { readonly kind: 'not_found' };
