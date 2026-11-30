import { loadAnimeList } from '../../../../../src/anime/data';
import { animeListRouteRequestFrom } from '../../../../../src/anime/list-route-request';
import {
  routeAnswerFrom,
  routeRefusal,
} from '../../../../../src/api/route-answer';

// The browser's catalog list (ADR 0017 slice 2a; the home row Retry island of 2b calls it). Public:
// it reads no cookie and copies no header of the request; the API gets only what apiClient()
// builds, the client IP included (loadAnimeList reads Vercel's x-forwarded-for, and headers()
// makes the route dynamic). Only GET: other methods get Next's 405.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ kind: string }> },
): Promise<Response> {
  const parsed = animeListRouteRequestFrom(
    (await params).kind,
    new URL(request.url).searchParams,
  );
  if (parsed.outcome === 'invalid') {
    return routeRefusal('VALIDATION_FAILED', 400, parsed.issues);
  }
  return routeAnswerFrom(await loadAnimeList(parsed.kind, parsed.limit));
}
