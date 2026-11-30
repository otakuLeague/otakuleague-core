import {
  ANIME_LIST_KINDS,
  ANIME_LIST_MAX_LIMIT,
  type AnimeListKind,
  type ValidationIssue,
} from '@otakuleague/shared-types';

// GET /api/anime/lists/:kind?limit=N (ADR 0017 slice 2a). Only `kind` and `limit` are read; any
// other parameter is dropped, and the loader rebuilds the outgoing query. A missing limit is
// refused: loadAnimeList takes one, and every browser call states what it asks for.

export type AnimeListRouteRequest =
  | {
      readonly outcome: 'valid';
      readonly kind: AnimeListKind;
      readonly limit: number;
    }
  | {
      readonly outcome: 'invalid';
      readonly issues: readonly ValidationIssue[];
    };

// Plain digits, no sign, no leading zero, no decimal: 1 to 99 before the range check.
const LIMIT_DIGITS = /^[1-9][0-9]?$/;

function listKindFrom(value: string): AnimeListKind | undefined {
  return ANIME_LIST_KINDS.find((kind) => kind === value);
}

/** Exactly one value, 1 to ANIME_LIST_MAX_LIMIT; anything else is undefined. */
function limitFrom(values: readonly string[]): number | undefined {
  const [value] = values;
  if (values.length !== 1 || value === undefined || !LIMIT_DIGITS.test(value)) {
    return undefined;
  }
  const limit = Number(value);
  return limit <= ANIME_LIST_MAX_LIMIT ? limit : undefined;
}

/** Messages name the rule, never the value sent. */
export function animeListRouteRequestFrom(
  kindParam: string,
  query: URLSearchParams,
): AnimeListRouteRequest {
  const kind = listKindFrom(kindParam);
  const limit = limitFrom(query.getAll('limit'));
  if (kind !== undefined && limit !== undefined) {
    return { outcome: 'valid', kind, limit };
  }
  return {
    outcome: 'invalid',
    issues: [
      ...(kind === undefined
        ? [
            {
              field: 'kind',
              message: `kind must be one of ${ANIME_LIST_KINDS.join(', ')}`,
            },
          ]
        : []),
      ...(limit === undefined
        ? [
            {
              field: 'limit',
              message: `limit must be one whole number from 1 to ${ANIME_LIST_MAX_LIMIT}`,
            },
          ]
        : []),
    ],
  };
}
