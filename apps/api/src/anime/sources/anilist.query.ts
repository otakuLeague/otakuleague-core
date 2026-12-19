/** One query per anime, by AniList id or by MAL id (exactly one variable is set). */
export const ANILIST_ANIME_QUERY = `query AnimeCore($id: Int, $idMal: Int) {
  Media(id: $id, idMal: $idMal, type: ANIME) {
    id
    idMal
    siteUrl
    isAdult
    title { romaji english native }
    synonyms
    format
    status
    startDate { year month day }
    endDate { year month day }
    season
    seasonYear
    episodes
    duration
    description
    coverImage { extraLarge large color }
    bannerImage
    trailer { id site }
    genres
    tags { name rank isGeneralSpoiler isMediaSpoiler }
    studios { edges { isMain node { name isAnimationStudio } } }
    averageScore
    popularity
    favourites
    rankings { rank type allTime format }
    staff(sort: [RELEVANCE, ROLE], perPage: 10) { edges { role node { name { full } } } }
    externalLinks { site url type }
    nextAiringEpisode { episode airingAt }
    source(version: 3)
    countryOfOrigin
    hashtag
  }
}`;

/**
 * ADR 0008: summaries and relations of up to 50 anime per request (AniList caps `perPage`
 * at 50). `relationType(version: 2)` is pinned: version 2 has SOURCE, COMPILATION and
 * CONTAINS. The walk fixtures are recorded with exactly this query.
 */
export const ANILIST_RELATIONS_QUERY = `query RelationNodes($ids: [Int], $perPage: Int) {
  Page(perPage: $perPage) {
    pageInfo { hasNextPage perPage }
    media(id_in: $ids, type: ANIME) {
      id type isAdult format status startDate { year month day } title { english romaji } coverImage { large }
      relations {
        edges {
          relationType(version: 2)
          node { id type isAdult format status startDate { year month day } title { english romaji } coverImage { large } }
        }
      }
    }
  }
}`;

/** AniList's `perPage` maximum: cards per stored list page. */
export const LIST_PAGE_SIZE = 50;

/**
 * ADR 0016: one block of up to 50 cards of a catalog list. `isAdult: false` is asked of
 * AniList and checked again by the mapper. Fields are exactly what a list card renders.
 */
export const ANILIST_LIST_QUERY = `query ListPage($page: Int, $perPage: Int, $sort: [MediaSort], $status: MediaStatus, $season: MediaSeason, $seasonYear: Int, $genre: String) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { hasNextPage }
    media(type: ANIME, isAdult: false, sort: $sort, status: $status, season: $season, seasonYear: $seasonYear, genre: $genre) {
      id isAdult title { romaji english } coverImage { large color }
      format status episodes season seasonYear startDate { year month day }
      genres popularity averageScore
    }
  }
}`;

/** AniList's `perPage` maximum on `Media.characters` and `Media.staff` (ADR 0025): assumed; checked live before slice 1 merges (ADR 0025 gate). */
export const CAST_PAGE_SIZE = 25;

/**
 * ADR 0025: one page of an anime's characters with one language's voice actors, and/or one
 * page of its staff. `@include` switches pick the parts: the first Japanese call of an anime
 * carries both, every other call one. `isAdult` rides along so an adult answer is refused.
 * Descriptions, alternative names and spoiler names are deliberately not asked for.
 */
export const ANILIST_CAST_QUERY = `query CastPage($id: Int, $page: Int, $perPage: Int, $language: StaffLanguage, $withCharacters: Boolean!, $withStaff: Boolean!) {
  Media(id: $id, type: ANIME) {
    id
    isAdult
    siteUrl
    characters(page: $page, perPage: $perPage, sort: [ROLE, RELEVANCE, ID]) @include(if: $withCharacters) {
      pageInfo { hasNextPage }
      edges {
        role
        node { id name { full native } image { large } favourites }
        voiceActorRoles(language: $language, sort: [RELEVANCE, ID]) {
          roleNotes
          dubGroup
          voiceActor { id name { full native } image { large } favourites }
        }
      }
    }
    staff(page: $page, perPage: $perPage, sort: [RELEVANCE, ID]) @include(if: $withStaff) {
      pageInfo { hasNextPage }
      edges {
        role
        node { id name { full native } image { large } favourites }
      }
    }
  }
}`;
