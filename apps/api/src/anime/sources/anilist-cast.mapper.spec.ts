import { describe, expect, it } from 'vitest';
import { mapAniListCast as mapWithId } from './anilist-cast.mapper';
import { fixture } from './fixtures';
import { record } from './parse';

const mapAniListCast = (
  data: unknown,
  request: Parameters<typeof mapWithId>[2],
  id = 1,
) => mapWithId(data, id, request);
const both = { withCharacters: true, withStaff: true };
const charactersOnly = { withCharacters: true, withStaff: false };
const staffOnly = { withCharacters: false, withStaff: true };

const CDN = 'https://s4.anilist.co/file/anilistcdn/character/large/c1.jpg';
const person = (id: number, full: string | null, extra = {}) => ({
  id,
  name: { full, native: null },
  image: { large: CDN },
  favourites: 10,
  ...extra,
});
/** A character edge whose real AniList shape has `voiceActorRoles: []` when nobody is listed. */
const edge = (role: string, node: unknown, voiceActorRoles: unknown = []) => ({
  role,
  node,
  voiceActorRoles,
});
const edges = (list: unknown[], hasNextPage = false) => ({
  pageInfo: { hasNextPage },
  edges: list,
});
const media = (parts: Record<string, unknown>) => ({
  data: { Media: { id: 1, isAdult: false, ...parts } },
});
const charactersOf = (list: unknown[]) => media({ characters: edges(list) });
/** Recorded live from graphql.anilist.co on 2026-12-19 (Attack on Titan, page 1, Japanese). */
const castFixture = () =>
  record(fixture('cast/anilist-cast-attack-on-titan-japanese-page1')).response;
/** Hand-built edge cases a real first page lacks: background role, no voice actor, scoped roles. */
const edgeCaseFixture = () =>
  record(fixture('cast/anilist-cast-synthetic-edge-cases')).response;
const dataOf = (response: unknown) => record(response).data;

describe('mapAniListCast', () => {
  it('maps the characters and staff of a first Japanese page', () => {
    const page = mapAniListCast(dataOf(castFixture()), both, 16498);

    expect(page?.characters?.hasNextPage).toBe(true);
    expect(page?.characters?.entries).toHaveLength(25);
    expect(page?.characters?.entries[0]).toMatchObject({
      role: 'MAIN',
      character: {
        anilistId: 40882,
        name: 'Eren Yeager',
        nativeName: 'エレン・イェーガー',
        favourites: 32743,
      },
      voices: [{ person: { anilistId: 95672, name: 'Yuuki Kaji' } }],
    });
    expect(page?.staff?.hasNextPage).toBe(true);
    expect(page?.staff?.entries).toHaveLength(25);
    expect(page?.siteUrl).toBe('https://anilist.co/anime/16498');
  });

  it('keeps several voice actors with their note and dub group, in order', () => {
    const page = mapAniListCast(
      dataOf(
        charactersOf([
          {
            role: 'MAIN',
            node: person(1, 'Hero'),
            voiceActorRoles: [
              {
                roleNotes: null,
                dubGroup: null,
                voiceActor: person(7, 'Adult'),
              },
              {
                roleNotes: 'child',
                dubGroup: 'Netflix',
                voiceActor: person(8, 'Kid'),
              },
            ],
          },
        ]),
      ),
      charactersOnly,
    );

    expect(page?.characters?.entries[0]?.voices).toMatchObject([
      { person: { anilistId: 7 }, note: null, dubGroup: null },
      { person: { anilistId: 8 }, note: 'child', dubGroup: 'Netflix' },
    ]);
  });

  it('keeps a character with no voice actor, with an empty list', () => {
    const page = mapAniListCast(dataOf(edgeCaseFixture()), both, 16498);
    const background = page?.characters?.entries[3];

    expect(background).toMatchObject({ role: 'BACKGROUND', voices: [] });
    expect(background?.character).toMatchObject({
      imageUrl: null,
      favourites: null,
      nativeName: null,
    });
  });

  it('drops an edge whose voiceActorRoles is missing or not an array', () => {
    const page = mapAniListCast(
      charactersOf([
        { role: 'MAIN', node: person(1, 'No field') },
        { role: 'MAIN', node: person(2, 'Not array'), voiceActorRoles: {} },
        edge('MAIN', person(3, 'Kept')),
      ]).data,
      charactersOnly,
    );

    expect(page?.characters?.entries.map((c) => c.character.name)).toEqual([
      'Kept',
    ]);
  });

  it('drops an edge whose voice entries are all unusable, and a page of only such edges is null', () => {
    const unusable = [{ voiceActor: null }, { voiceActor: person(7, null) }];
    const mixed = mapAniListCast(
      charactersOf([
        edge('MAIN', person(1, 'Lost'), unusable),
        edge('MAIN', person(2, 'Kept')),
      ]).data,
      charactersOnly,
    );
    const onlyLost = mapAniListCast(
      charactersOf([edge('MAIN', person(1, 'Lost'), unusable)]).data,
      charactersOnly,
    );

    expect(mixed?.characters?.entries.map((c) => c.character.name)).toEqual([
      'Kept',
    ]);
    expect(onlyLost).toBeNull();
  });

  it('cuts voice actors at five per character', () => {
    const roles = Array.from({ length: 8 }, (_, i) => ({
      voiceActor: person(100 + i, `Actor ${i}`),
    }));
    const page = mapAniListCast(
      dataOf(charactersOf([edge('MAIN', person(1, 'Hero'), roles)])),
      charactersOnly,
    );

    expect(page?.characters?.entries[0]?.voices).toHaveLength(5);
  });

  it('drops an edge whose role is outside the three, and one without id or name', () => {
    const page = mapAniListCast(
      dataOf(
        charactersOf([
          edge('MAIN', person(1, 'Kept')),
          { role: 'GUEST', node: person(2, 'Unknown role') },
          { role: null, node: person(3, 'No role') },
          { role: 'MAIN', node: person(4, null) },
          { role: 'MAIN', node: { ...person(5, 'No id'), id: 'x' } },
          { role: 'MAIN', node: null },
        ]),
      ),
      charactersOnly,
    );

    expect(page?.characters?.entries.map((c) => c.character.name)).toEqual([
      'Kept',
    ]);
  });

  it('keeps https AniList images only, and bounds long names', () => {
    const page = mapAniListCast(
      dataOf(
        charactersOf([
          {
            role: 'MAIN',
            node: person(1, `  ${'x'.repeat(500)}  `, {
              image: { large: 'http://s4.anilist.co/a.jpg' },
            }),
            voiceActorRoles: [],
          },
          {
            role: 'MAIN',
            node: person(2, 'Elsewhere', {
              image: { large: 'https://evil.example/a.jpg' },
            }),
            voiceActorRoles: [],
          },
          edge('MAIN', person(3, 'Bad count', { favourites: -4 })),
          edge('MAIN', person(4, 'Huge count', { favourites: 2_147_483_648 })),
        ]),
      ),
      charactersOnly,
    );
    const [long, elsewhere, bad, huge] = page?.characters?.entries ?? [];

    expect(long?.character.name).toHaveLength(300);
    expect(long?.character.imageUrl).toBeNull();
    expect(elsewhere?.character.imageUrl).toBeNull();
    expect(bad?.character.favourites).toBeNull();
    expect(huge?.character.favourites).toBeNull();
  });

  it('strips control and bidi characters from names, notes and staff roles', () => {
    const dirty = (text: string) => `\u202E${text}\u200B\n`;
    const page = mapAniListCast(
      media({
        characters: edges([
          edge('MAIN', person(1, dirty('abc')), [
            {
              roleNotes: dirty('child'),
              dubGroup: dirty('Group'),
              voiceActor: person(7, dirty('Actor')),
            },
          ]),
        ]),
        staff: edges([
          { role: dirty('Music'), node: person(2, dirty('Composer')) },
        ]),
      }).data,
      both,
    );
    const first = page?.characters?.entries[0];

    expect(first?.character.name).toBe('abc');
    expect(first?.voices[0]).toMatchObject({
      note: 'child',
      dubGroup: 'Group',
      person: { name: 'Actor' },
    });
    expect(page?.staff?.entries[0]).toMatchObject({
      role: 'Music',
      person: { name: 'Composer' },
    });
  });

  it('keeps one person on two characters as two credits with the same id', () => {
    const actor = person(7, 'Busy Actor');
    const page = mapAniListCast(
      dataOf(
        charactersOf([
          {
            role: 'MAIN',
            node: person(1, 'A'),
            voiceActorRoles: [{ voiceActor: actor }],
          },
          {
            role: 'SUPPORTING',
            node: person(2, 'B'),
            voiceActorRoles: [{ voiceActor: actor }],
          },
        ]),
      ),
      charactersOnly,
    );

    expect(
      page?.characters?.entries.map((c) => c.voices[0]?.person.anilistId),
    ).toEqual([7, 7]);
  });

  it('keeps staff roles raw, scope included', () => {
    const page = mapAniListCast(dataOf(edgeCaseFixture()), staffOnly, 16498);

    expect(page?.characters).toBeNull();
    expect(page?.staff?.entries.map((s) => s.role)).toEqual([
      'Original Creator',
      'Director',
      'Episode Director (eps 1, 5)',
      'Key Animation (ep 3)',
    ]);
  });

  it('drops staff without a role', () => {
    const page = mapAniListCast(
      dataOf(
        media({
          staff: edges([
            { role: null, node: person(1, 'No role') },
            { role: 'Music', node: person(2, 'Composer') },
          ]),
        }),
      ),
      staffOnly,
    );

    expect(page?.staff?.entries.map((s) => s.person.name)).toEqual([
      'Composer',
    ]);
  });

  it('is null for an empty page that claims a next page', () => {
    expect(
      mapAniListCast(
        media({ characters: edges([], true) }).data,
        charactersOnly,
      ),
    ).toBeNull();
  });

  it('maps an empty cast to an empty page without a next page', () => {
    const page = mapAniListCast(
      media({ characters: edges([]), staff: edges([]) }).data,
      both,
    );

    expect(page).toEqual({
      siteUrl: 'https://anilist.co/anime/1',
      characters: { entries: [], hasNextPage: false },
      staff: { entries: [], hasNextPage: false },
    });
  });

  it('is null for an adult, unflagged, missing or part-less answer', () => {
    const ok = { characters: edges([]) };

    expect(
      mapAniListCast({ Media: { isAdult: true, ...ok } }, charactersOnly),
    ).toBeNull();
    expect(
      mapAniListCast({ Media: { isAdult: null, ...ok } }, charactersOnly),
    ).toBeNull();
    expect(mapAniListCast({ Media: null }, charactersOnly)).toBeNull();
    expect(mapAniListCast(null, charactersOnly)).toBeNull();
    expect(mapAniListCast(dataOf(media({})), charactersOnly)).toBeNull();
    expect(
      mapAniListCast(dataOf(media({ characters: edges([]) })), both),
    ).toBeNull();
  });

  it('is null when pageInfo is missing or hasNextPage is not a boolean', () => {
    const edge = { role: 'MAIN', node: person(1, 'Hero') };

    expect(
      mapAniListCast(
        media({ characters: { edges: [edge] } }).data,
        charactersOnly,
      ),
    ).toBeNull();
    expect(
      mapAniListCast(
        media({
          characters: { pageInfo: { hasNextPage: null }, edges: [edge] },
        }).data,
        charactersOnly,
      ),
    ).toBeNull();
  });

  it('is null when edges exist and every one was dropped', () => {
    expect(
      mapAniListCast(
        charactersOf([{ role: 'GUEST', node: person(1, 'Nobody') }]).data,
        charactersOnly,
      ),
    ).toBeNull();
  });

  it('is null for more edges than one page', () => {
    const list = Array.from({ length: 26 }, (_, i) => ({
      role: 'MAIN',
      node: person(i + 1, `C${i}`),
    }));

    expect(mapAniListCast(charactersOf(list).data, charactersOnly)).toBeNull();
  });

  it('is null for another anime than the one asked for', () => {
    expect(mapAniListCast(dataOf(castFixture()), both, 999)).toBeNull();
  });

  it('builds the anime page URL from the requested id, whatever AniList sends', () => {
    const page = mapAniListCast(
      media({ siteUrl: 'https://evil.example/', characters: edges([]) }).data,
      charactersOnly,
      1,
    );

    expect(page?.siteUrl).toBe('https://anilist.co/anime/1');
  });

  it('skips a voice entry without a voice actor and cuts its notes at 300', () => {
    const page = mapAniListCast(
      charactersOf([
        {
          role: 'MAIN',
          node: person(1, 'Hero'),
          voiceActorRoles: [
            { roleNotes: 'x', voiceActor: null },
            {
              roleNotes: 'n'.repeat(400),
              dubGroup: 'g'.repeat(400),
              voiceActor: person(7, 'Actor'),
            },
          ],
        },
      ]).data,
      charactersOnly,
    );
    const voices = page?.characters?.entries[0]?.voices ?? [];

    expect(voices).toHaveLength(1);
    expect(voices[0]?.note).toHaveLength(300);
    expect(voices[0]?.dubGroup).toHaveLength(300);
  });

  it('looks at no more than 50 voice entries per character, then drops an edge with none usable', () => {
    const roles = [
      ...Array.from({ length: 50 }, () => ({ voiceActor: null })),
      { voiceActor: person(7, 'Too far down') },
    ];
    const page = mapAniListCast(
      charactersOf([edge('MAIN', person(1, 'Hero'), roles)]).data,
      charactersOnly,
    );

    // The usable entry sits past the 50 looked at, so the edge has no usable voice: dropped.
    expect(page).toBeNull();
  });
});
