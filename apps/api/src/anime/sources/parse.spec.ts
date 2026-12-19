import { describe, expect, it } from 'vitest';
import {
  boundedPlainText,
  int4Count,
  anilistImageUrl,
  boundedNames,
  countryCode,
  hashtags,
  httpUrl,
  myanimelistImageUrl,
  partialDate,
  stripTags,
  synopsisText,
} from './parse';

describe('countryCode', () => {
  it.each(['JP', 'KR', 'CN', 'ZZ'])('keeps %j', (input) => {
    expect(countryCode(input)).toBe(input);
  });

  it.each([
    'jp',
    'Jp',
    'JPN',
    'J',
    '',
    ' JP',
    'JP ',
    'J1',
    'Japan',
    'ＪＰ',
    81,
    null,
    undefined,
  ])('returns null for %j', (input) => {
    expect(countryCode(input)).toBeNull();
  });
});

describe('hashtags', () => {
  it('splits one string into every tag, in order', () => {
    expect(hashtags('#フリーレン #frieren')).toEqual([
      '#フリーレン',
      '#frieren',
    ]);
  });

  it('keeps a single tag and splits tags glued together', () => {
    expect(hashtags('#frieren')).toEqual(['#frieren']);
    expect(hashtags('#a#b')).toEqual(['#a', '#b']);
  });

  it('stores a full-width ＃ as #', () => {
    expect(hashtags('＃葬送のフリーレン #frieren')).toEqual([
      '#葬送のフリーレン',
      '#frieren',
    ]);
  });

  it('drops words without #, a lone #, and duplicates', () => {
    expect(hashtags('anime #a lone # #a ＃a #b')).toEqual(['#a', '#b']);
  });

  it('drops tags over 100 characters and keeps one of exactly 100', () => {
    const exactly = `#${'x'.repeat(99)}`;
    expect(hashtags(`${exactly} #${'x'.repeat(100)} #ok`)).toEqual([
      exactly,
      '#ok',
    ]);
  });

  it('trims trailing punctuation, so tags split by 、 stay two', () => {
    expect(hashtags('#a、#b')).toEqual(['#a', '#b']);
    expect(hashtags('#frieren! #x。 #、')).toEqual(['#frieren', '#x']);
  });

  it('removes zero-width characters and dedupes case-insensitively, keeping the first spelling', () => {
    expect(hashtags('#fri\u200Beren #Frieren #FRIEREN #other')).toEqual([
      '#frieren',
      '#other',
    ]);
  });

  it('pins the current behaviour for a URL: its fragment counts as a tag', () => {
    expect(hashtags('https://example.com/p#frag')).toEqual(['#frag']);
  });

  it('keeps middle dots and underscores, and drops URL, markup, control and bidi characters', () => {
    expect(hashtags('#ぼっち・ざ・ろっく #a_b #x·y')).toEqual([
      '#ぼっち・ざ・ろっく',
      '#a_b',
      '#x·y',
    ]);
    expect(hashtags('#../intent/tweet?text=x')).toEqual([]);
    expect(hashtags('#a\u202Eb')).toEqual(['#ab']);
    expect(hashtags('#a\u001Bb #c\u00ADd')).toEqual(['#a', '#cd']);
    expect(hashtags('#<b>x</b>')).toEqual([]);
  });

  it('cuts hostile input short and stays linear', () => {
    const started = performance.now();

    expect(hashtags(`#${'!'.repeat(80_000)}a`)).toEqual([]);
    expect(hashtags(`${'#'.repeat(80_000)}a`).length).toBeLessThanOrEqual(5);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('keeps the first 5 only', () => {
    expect(hashtags('#1 #2 #3 #4 #5 #6 #7')).toEqual([
      '#1',
      '#2',
      '#3',
      '#4',
      '#5',
    ]);
  });

  it.each([null, undefined, 42, '', '   ', 'no tags here', '#', '# #'])(
    'returns an empty list for %j',
    (input) => {
      expect(hashtags(input)).toEqual([]);
    },
  );
});

describe('synopsisText', () => {
  it('turns AniList HTML into paragraphs of plain text', () => {
    expect(
      synopsisText(
        'Centuries ago, <i>mankind</i> was slaughtered.<br><br>\nNow &mdash; &quot;Titans&quot; &amp; walls.<br>(Source: Crunchyroll)',
      ),
    ).toBe(
      'Centuries ago, mankind was slaughtered.\n\nNow — "Titans" & walls.\n(Source: Crunchyroll)',
    );
  });

  it('drops scripts and styles with their content, and every other tag', () => {
    expect(
      synopsisText(
        '<p>Hi</p><script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)>there',
      ),
    ).toBe('Hi\n\nthere');
  });

  it('decodes escaped markup to text, which the web app renders as text', () => {
    expect(synopsisText('&lt;b&gt;bold&lt;/b&gt; &#39;x&#x27;')).toBe(
      "<b>bold</b> 'x'",
    );
  });

  it('collapses blank lines and trims', () => {
    expect(synopsisText('  a  \r\n\r\n\r\n\r\n  b  ')).toBe('a\n\nb');
  });

  it.each([null, 42, '', '   ', '<br><br>'])('returns null for %j', (input) => {
    expect(synopsisText(input)).toBeNull();
  });
});

describe('partialDate', () => {
  it('keeps the known parts', () => {
    expect(partialDate({ year: 2026, month: null, day: null })).toEqual({
      year: 2026,
      month: null,
      day: null,
    });
  });

  it('needs a year and drops out-of-range parts', () => {
    expect(partialDate({ year: null, month: 4, day: 7 })).toBeNull();
    expect(partialDate({ year: 2013, month: 13, day: 40 })).toEqual({
      year: 2013,
      month: null,
      day: null,
    });
  });
});

describe('httpUrl', () => {
  it.each([
    ['https://anilist.co/anime/1', 'https://anilist.co/anime/1'],
    ['HTTPS://anilist.co/x', 'HTTPS://anilist.co/x'],
    ['https:/s4.anilist.co/a.jpg', null],
    ['https:s4.anilist.co/a.jpg', null],
    ['https:\\s4.anilist.co/a.jpg', null],
    ['http:/x', null],
    ['javascript:alert(1)', null],
    ['not a url', null],
    [42, null],
  ])('%j -> %j', (input, expected) => {
    expect(httpUrl(input)).toBe(expected);
  });
});

const BAD_IMAGES: readonly unknown[] = [
  'http://s4.anilist.co/a.jpg',
  'https://evil.example/a.jpg',
  'https://anilist.co.evil.example/a.jpg',
  'https://evilanilist.co/a.jpg',
  'https://cdn.myanimelist.net.evil.example/a.jpg',
  'https://evilmyanimelist.net/a.jpg',
  'https://user:pw@s4.anilist.co/a.jpg',
  'HTTPS://s4.anilist.co/a.jpg',
  'https://s4.anilist.co:8443/a.jpg',
  'https://s4.anilist.co\\@evil.example/a.jpg',
  'https://@s4.anilist.co/a.jpg',
  'https://s4%2Eanilist.co/a.jpg',
  'https://s4.anilist.co/a\t.jpg',
  'https://\\s4.anilist.co/a.jpg',
  `https://s4.anilist.co/${'a'.repeat(2_048)}`,
  'https:/s4.anilist.co/a.jpg',
  'https:s4.anilist.co/a.jpg',
  'https:\\s4.anilist.co/a.jpg',
  '//s4.anilist.co/a.jpg',
  '',
  null,
  42,
];

describe('anilistImageUrl', () => {
  it.each(['https://s4.anilist.co/a.jpg', 'https://anilist.co/a.jpg'])(
    'keeps %s',
    (url) => {
      expect(anilistImageUrl(url)).toBe(url);
    },
  );

  it.each([...BAD_IMAGES, 'https://cdn.myanimelist.net/a.jpg'])(
    'rejects %j',
    (url) => {
      expect(anilistImageUrl(url)).toBeNull();
    },
  );
});

describe('myanimelistImageUrl', () => {
  it('keeps the MyAnimeList CDN', () => {
    const url = 'https://cdn.myanimelist.net/images/a.jpg';
    expect(myanimelistImageUrl(url)).toBe(url);
  });

  it.each([...BAD_IMAGES, 'https://s4.anilist.co/a.jpg'])(
    'rejects %j',
    (url) => {
      expect(myanimelistImageUrl(url)).toBeNull();
    },
  );
});

describe('synopsisText hostile markup', () => {
  it('does not read inherited object keys as entities', () => {
    expect(synopsisText('&constructor; &__proto__; &toString;')).toBe(
      '&constructor; &__proto__; &toString;',
    );
  });

  it('drops a script after a stray "<"', () => {
    expect(synopsisText('1 < 2 <script>evil()</script> tail')).toBe(
      '1 < 2  tail',
    );
  });

  it('drops a script inside a comment', () => {
    expect(synopsisText('<!-- <script>x</script> -->')).toBe('<!--  -->');
  });
});

describe('synopsisText raw cap', () => {
  it('keeps 20,000 characters whole and cuts 20,001 to 20,000', () => {
    expect(synopsisText('a'.repeat(20_000))).toHaveLength(20_000);
    expect(synopsisText('a'.repeat(20_001))).toHaveLength(20_000);
  });

  it('drops a surrogate pair split by the cut', () => {
    const result = synopsisText(`${'a'.repeat(19_999)}\u{1F600}`);

    expect(result).toHaveLength(19_999);
    // encodeURIComponent throws on a lone surrogate.
    expect(() => encodeURIComponent(result ?? '')).not.toThrow();
  });

  it('drops a tag cut in half', () => {
    expect(synopsisText(`${'a'.repeat(19_998)}<br>`)).toBe('a'.repeat(19_998));
  });

  it('drops an entity cut in half', () => {
    expect(synopsisText(`${'a'.repeat(19_996)}&amp;`)).toBe('a'.repeat(19_996));
  });
});

describe('stripTags', () => {
  it.each([
    ['a<br>b', 'a\nb'],
    ['a<br/>b', 'a\nb'],
    ['a<br />b', 'a\nb'],
    ['a</p >b', 'a\n\nb'],
    ['a<SCRIPT>x</SCRIPT>b', 'ab'],
    ['a<style>x</style >b', 'ab'],
    ['a<script>keep', 'akeep'],
    ['a<script>x<script>y', 'axy'],
    ['1 < 2', '1 < 2'],
    ['HP < 10.<br>Then more', 'HP < 10.\nThen more'],
    ['a < b</p>c', 'a < b\n\nc'],
    ['<i>x</i>', 'x'],
    ['', ''],
  ])('%j -> %j', (html, expected) => {
    expect(stripTags(html)).toBe(expected);
  });

  it.each([
    ['"<" x 1,048,576', '<'.repeat(1_048_576)],
    ['"<script>" x 131,072', '<script>'.repeat(131_072)],
    ['"<script" x 149,796', '<script'.repeat(149_796)],
  ])('is linear on hostile input: %s', (_name, html) => {
    const started = performance.now();

    stripTags(html);

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('boundedNames', () => {
  it('keeps each name once, cuts long ones and keeps the first 50', () => {
    const many = Array.from({ length: 60 }, (_, index) => `Studio ${index}`);

    expect(boundedNames(['A', 'A', ' B ', null, 7, ''])).toEqual(['A', 'B']);
    expect(boundedNames(['x'.repeat(400)])[0]).toHaveLength(300);
    expect(boundedNames(many)).toEqual(many.slice(0, 50));
    expect(boundedNames([])).toEqual([]);
    expect(
      boundedNames(['A\u202EB', 'AB', 'C\u001B\u200BD', 'E\u00ADF']),
    ).toEqual(['AB', 'CD', 'EF']);
  });
});

describe('boundedPlainText', () => {
  it('strips control, newline, bidi and zero-width characters, then trims and bounds', () => {
    expect(boundedPlainText('\u202E abc\u200B\n')).toBe('abc');
    expect(boundedPlainText('a'.repeat(400))).toHaveLength(300);
  });

  it('is null for non-strings and text that is empty once stripped', () => {
    expect(boundedPlainText(12)).toBeNull();
    expect(boundedPlainText('\u200B\u202E')).toBeNull();
    expect(boundedPlainText('   ')).toBeNull();
  });
});

describe('int4Count', () => {
  it('keeps 0 up to the int4 maximum', () => {
    expect(int4Count(0)).toBe(0);
    expect(int4Count(2_147_483_647)).toBe(2_147_483_647);
  });

  it('is null above it, negative, fractional or not a number', () => {
    expect(int4Count(2_147_483_648)).toBeNull();
    expect(int4Count(-1)).toBeNull();
    expect(int4Count(1.5)).toBeNull();
    expect(int4Count('3')).toBeNull();
  });
});
