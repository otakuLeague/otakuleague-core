import {
  type AnimeBySlug,
  type AnimeDetails,
  type AnimeFranchiseView,
  type AnimeListKind,
  type AnimeListCardPage,
  type AnimeListSeason,
  type AnimeSlugResolution,
  isAnimeFranchise,
  isAnimeListPage,
} from '@otakuleague/shared-types';
import { cache } from 'react';
import type { ApiResult } from '../api/client';
import { readClientIp } from '../api/client-ip';
import { apiClient } from '../api/server-client';

// One API call per request for each, shared by the layout, the tab page and generateMetadata.
// Loaders that can call AniList for a visitor (an import, a cold or stale list page) send the
// visitor's IP (ADR 0019); the others never read request headers.

/** Which anime a slug names: database only on the API side, fast even for an anime not imported yet. */
export const resolveAnimeSlug = cache(
  (slug: string): Promise<ApiResult<AnimeSlugResolution>> =>
    apiClient().call(`/anime/slugs/${encodeURIComponent(slug)}/resolve`),
);

/** The anime itself; may import it on a first visit (a few seconds): only behind Suspense. */
export const loadAnime = cache(
  async (canonicalSlug: string): Promise<ApiResult<AnimeBySlug>> =>
    apiClient().call(`/anime/slugs/${encodeURIComponent(canonicalSlug)}`, {
      // An import can take longer than the client's default timeout.
      timeoutMs: 15_000,
      clientIp: await readClientIp(),
    }),
);

/** An anime by its AniList id, imported on a first visit (a few seconds): the season links (OTA-172). */
export const loadAnimeByAnilistId = cache(
  async (anilistId: number): Promise<ApiResult<AnimeDetails>> =>
    apiClient().call(`/anime/anilist/${anilistId}`, {
      timeoutMs: 15_000,
      clientIp: await readClientIp(),
    }),
);

/** The season selector's main line (ADR 0008): stored data only, so a short timeout. */
export const loadFranchise = cache(
  (slug: string): Promise<ApiResult<AnimeFranchiseView>> =>
    apiClient().call(`/anime/slugs/${encodeURIComponent(slug)}/franchise`, {
      timeoutMs: 2_000,
      // A drifted body is an invalid_response: it only hides the selector.
      isExpectedBody: isAnimeFranchise,
    }),
);

/** Which slice of a catalog list to ask for; season and year only go with `seasonal`. */
export interface AnimeListPageRequest {
  readonly season?: AnimeListSeason;
  readonly cursor?: string | null;
  readonly limit: number;
}

/** One page of a catalog list (ADR 0016), card fields only. A drifted body is an invalid_response. */
export async function loadAnimeListPage(
  kind: AnimeListKind,
  request: AnimeListPageRequest,
): Promise<ApiResult<AnimeListCardPage>> {
  const query = new URLSearchParams();
  if (request.season !== undefined) {
    query.set('season', request.season.season);
    query.set('year', String(request.season.year));
  }
  if (request.cursor !== undefined && request.cursor !== null) {
    query.set('cursor', request.cursor);
  }
  query.set('limit', String(request.limit));
  return apiClient().call(
    `/anime/lists/${encodeURIComponent(kind)}?${query.toString()}`,
    { isExpectedBody: isAnimeListPage, clientIp: await readClientIp() },
  );
}

/** The first page of a catalog list: the home rows. */
export function loadAnimeList(
  kind: AnimeListKind,
  limit: number,
): Promise<ApiResult<AnimeListCardPage>> {
  return loadAnimeListPage(kind, { limit });
}
