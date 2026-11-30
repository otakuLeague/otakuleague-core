import { describe, expect, it } from 'vitest';
import { animeListRouteRequestFrom } from './list-route-request';

const parse = (kind: string, query: string) =>
  animeListRouteRequestFrom(kind, new URLSearchParams(query));
const fieldsOf = (kind: string, query: string) => {
  const request = parse(kind, query);
  return request.outcome === 'invalid'
    ? request.issues.map(({ field }) => field)
    : [];
};

describe('animeListRouteRequestFrom', () => {
  it.each([
    ['airing', 'limit=12', 12],
    ['top', 'limit=1', 1],
    ['seasonal', 'limit=50', 50],
  ])('accepts %s with %s', (kind, query, limit) => {
    expect(parse(kind, query)).toEqual({ outcome: 'valid', kind, limit });
  });

  it('keeps only kind and limit, whatever else the query holds', () => {
    expect(
      parse('airing', 'limit=12&cursor=abc&season=FALL&year=2026&genre=Drama'),
    ).toEqual({ outcome: 'valid', kind: 'airing', limit: 12 });
  });

  it.each(['unknown', 'AIRING', 'Top', '', 'top ', 'top/../me'])(
    'refuses the kind %j',
    (kind) => {
      expect(fieldsOf(kind, 'limit=12')).toEqual(['kind']);
    },
  );

  it.each([
    'limit=0',
    'limit=51',
    'limit=1.5',
    'limit=-1',
    'limit=abc',
    'limit=01',
    'limit=+5',
    'limit=%205',
    'limit=1e1',
    'limit=',
    '',
    'cursor=abc',
    'limit=12&limit=12',
  ])('refuses the query %j', (query) => {
    expect(fieldsOf('top', query)).toEqual(['limit']);
  });

  it('names both fields, and never echoes what was sent', () => {
    const request = parse('<b>x</b>', 'limit=<b>9</b>');

    expect(fieldsOf('<b>x</b>', 'limit=<b>9</b>')).toEqual(['kind', 'limit']);
    expect(JSON.stringify(request)).not.toContain('<b>');
  });
});
