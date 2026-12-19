import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AniListAdapter } from './anilist.adapter';
import { fixture } from './fixtures';
import { record } from './parse';
import { AnimeSourceSettings, type SourceSettings } from './source-settings';
import {
  SourceUnavailableError,
  UnusableAnswerError,
  type CastRequest,
} from './source.types';

const FIXTURE = 'cast/anilist-cast-attack-on-titan-japanese-page1';
const first: CastRequest = {
  page: 1,
  language: 'JAPANESE',
  withCharacters: true,
  withStaff: true,
};

describe('AniListAdapter.fetchCastPage', () => {
  let server: Server;
  let variablesSeen: Record<string, unknown>[];
  let respond: (res: import('node:http').ServerResponse) => void;

  const adapter = (minIntervalMs = 0, coolDownMs = 0) =>
    new AniListAdapter(
      new (class extends AnimeSourceSettings {
        get(): SourceSettings {
          return {
            enabled: true,
            baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
            minIntervalMs,
            timeoutMs: 2_000,
            maxRetryAfterMs: 1_000,
            coolDownMs,
            maxQueueMs: 5_000,
          };
        }
      })(),
    );
  const answer = (body: unknown) => (res: import('node:http').ServerResponse) =>
    void res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(body));
  const recorded = () => record(fixture(FIXTURE)).response;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        variablesSeen.push(
          record(record(JSON.parse(raw) as unknown).variables),
        );
        respond(res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
  });

  beforeEach(() => {
    variablesSeen = [];
    respond = answer(recorded());
  });

  afterAll(() => {
    server.close();
  });

  it('asks for one page of both parts with the language, and maps them', async () => {
    const result = await adapter().fetchCastPage(16498, first, 'visitor');

    expect(variablesSeen).toEqual([
      { ...record(record(fixture(FIXTURE)).variables), perPage: 25 },
    ]);
    expect(result.kind).toBe('found');
    if (result.kind !== 'found') return;
    expect(result.page.characters?.entries).toHaveLength(25);
    expect(result.page.characters?.hasNextPage).toBe(true);
    expect(result.page.staff?.entries).toHaveLength(25);
  });

  it('sends a later page of one language, characters only', async () => {
    const request: CastRequest = {
      page: 3,
      language: 'FRENCH',
      withCharacters: true,
      withStaff: false,
    };
    respond = answer({
      data: {
        Media: {
          id: 7,
          isAdult: false,
          characters: { pageInfo: { hasNextPage: false }, edges: [] },
        },
      },
    });

    const result = await adapter().fetchCastPage(7, request, 'visitor');

    expect(variablesSeen[0]).toMatchObject({
      id: 7,
      page: 3,
      language: 'FRENCH',
      withCharacters: true,
      withStaff: false,
    });
    expect(result).toEqual({
      kind: 'found',
      page: {
        siteUrl: 'https://anilist.co/anime/7',
        characters: { entries: [], hasNextPage: false },
        staff: null,
      },
    });
  });

  it('reports an unknown anime (HTTP 404) as not found', async () => {
    respond = (res) =>
      void res
        .writeHead(404, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: { Media: null } }));
    const source = adapter(0, 60_000);

    await expect(
      source.fetchCastPage(16498, first, 'visitor'),
    ).resolves.toEqual({
      kind: 'not_found',
    });
    expect(source.isDown()).toBe(false);
  });

  it('fails and cools down on an HTTP error', async () => {
    respond = (res) => void res.writeHead(500).end();
    const source = adapter(0, 60_000);

    await expect(
      source.fetchCastPage(16498, first, 'visitor'),
    ).rejects.toBeInstanceOf(SourceUnavailableError);
    expect(source.isDown()).toBe(true);
  });

  it('refuses data that arrives with GraphQL errors, without cooling down', async () => {
    respond = answer({
      ...record(recorded()),
      errors: [{ message: 'partial' }],
    });
    const source = adapter(0, 60_000);

    await expect(
      source.fetchCastPage(16498, first, 'visitor'),
    ).rejects.toBeInstanceOf(UnusableAnswerError);
    expect(source.isDown()).toBe(false);
  });

  it.each([
    ['an adult', true],
    ['an unflagged', null],
  ])('refuses %s Media', async (_label, isAdult) => {
    const body = record(recorded());
    respond = answer({
      data: { Media: { ...record(record(body.data).Media), isAdult } },
    });

    await expect(
      adapter().fetchCastPage(16498, first, 'visitor'),
    ).rejects.toThrow(/trustworthy/);
  });

  it('refuses an answer without the part that was asked for', async () => {
    respond = answer({ data: { Media: { id: 16498, isAdult: false } } });

    await expect(
      adapter().fetchCastPage(16498, first, 'visitor'),
    ).rejects.toBeInstanceOf(UnusableAnswerError);
  });

  it('a background fetch takes only a free slot, without cooling down', async () => {
    const source = adapter(60_000);
    await source.fetchCastPage(16498, first, 'visitor');

    await expect(
      source.fetchCastPage(16498, { ...first, page: 2 }, 'background'),
    ).rejects.toMatchObject({ reason: 'queue full' });
    expect(source.isDown()).toBe(false);
    expect(variablesSeen).toHaveLength(1);
  });

  it('refuses HTTP 200 with a null Media, without cooling down', async () => {
    respond = answer({ data: { Media: null } });
    const source = adapter(0, 60_000);

    await expect(
      source.fetchCastPage(16498, first, 'visitor'),
    ).rejects.toBeInstanceOf(UnusableAnswerError);
    expect(source.isDown()).toBe(false);
  });

  it('refuses a Media that is another anime', async () => {
    await expect(
      adapter().fetchCastPage(1, first, 'visitor'),
    ).rejects.toBeInstanceOf(UnusableAnswerError);
  });

  it.each([0, 201, 1.5, Number.NaN])(
    'rejects page %s before sending anything',
    async (page) => {
      await expect(
        adapter().fetchCastPage(16498, { ...first, page }, 'visitor'),
      ).rejects.toBeInstanceOf(RangeError);
      expect(variablesSeen).toHaveLength(0);
    },
  );

  it('rejects a request for neither part', async () => {
    await expect(
      adapter().fetchCastPage(
        16498,
        { ...first, withCharacters: false, withStaff: false },
        'visitor',
      ),
    ).rejects.toBeInstanceOf(RangeError);
  });
});
