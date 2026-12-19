import type { AnimeDataSource, PartialDate } from '@otakuleague/shared-types';

// Source responses are `unknown` until checked field by field: a field that is missing or
// changes type becomes null (or empty), and the rest of the import goes on.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** A trimmed, non-empty string, or null. */
export function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Postgres rejects NUL in text columns: one would fail the whole import.
  const trimmed = value.replaceAll('\u0000', '').trim();
  return trimmed === '' ? null : trimmed;
}

export function texts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(text).filter((item) => item !== null)
    : [];
}

/** A whole number >= min, or null. */
export function integer(value: unknown, min = 0): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min
    ? value
    : null;
}

export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  return allowed.find((candidate) => candidate === value) ?? null;
}

/** Two upper-case letters (ISO 3166-1 alpha-2 shape, not the registry), or null. */
export function countryCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{2}$/.test(value) ? value : null;
}

export const MAX_PRODUCERS = 50;
const MAX_HASHTAGS = 5;
const MAX_HASHTAG_CHARS = 100;
const MAX_HASHTAG_SOURCE_CHARS = 1_000;

/**
 * AniList's `hashtag` is one string that can hold several tags ("#フリーレン #frieren"). The
 * text is cut to 1,000 characters first (linear work on hostile input) and format characters
 * (zero-width, bidi, soft hyphen) are removed. Every "#" (or full-width "＃", stored as "#")
 * followed by letters, marks, digits, "_" or a middle dot is a tag, so URL and markup
 * characters end it ("#a、#b" gives two tags). Words without "#", a bare "#", case-insensitive
 * duplicates (first spelling kept) and over-long tags are dropped; the first 5 are kept.
 */
export function hashtags(value: unknown): string[] {
  const raw = text(value);
  if (raw === null) return [];
  const found = (
    raw
      .slice(0, MAX_HASHTAG_SOURCE_CHARS)
      .replace(/\p{Cf}/gu, '')
      .match(/[#＃][\p{L}\p{M}\p{N}_·・･]+/gu) ?? []
  )
    .map((tag) => `#${tag.slice(1)}`)
    .filter((tag) => tag.length <= MAX_HASHTAG_CHARS);
  const seen = new Set<string>();
  const unique = found.filter((tag) => {
    const key = tag.toLowerCase();
    return seen.has(key) ? false : (seen.add(key), true);
  });
  return unique.slice(0, MAX_HASHTAGS);
}

/** Company names bounded before they are stored: each once, at most 300 characters, first 50. */
export function boundedNames(values: readonly unknown[]): string[] {
  const names = values
    .map((value) => boundedPlainText(value))
    .filter((name) => name !== null);
  return [...new Set(names)].slice(0, MAX_PRODUCERS);
}

/**
 * An absolute http(s) URL, or null. The text must start with "scheme://": the URL parser
 * would also accept "https:/path" and "https:host", which browsers read differently.
 */
export function httpUrl(value: unknown): string | null {
  const candidate = text(value);
  if (
    candidate === null ||
    !/^https?:\/\//i.test(candidate) ||
    !URL.canParse(candidate)
  ) {
    return null;
  }
  const { protocol } = new URL(candidate);
  return protocol === 'https:' || protocol === 'http:' ? candidate : null;
}

/** "#rrggbb", or null. */
export function hexColor(value: unknown): string | null {
  const color = text(value);
  return color !== null && /^#[0-9a-f]{6}$/i.test(color)
    ? color.toLowerCase()
    : null;
}

/** Postgres int4 maximum: AniList ids are far below it. */
const MAX_ID = 2_147_483_647;

/** An AniList id: 1 to the int4 maximum, or null. */
export function anilistId(value: unknown): number | null {
  const id = integer(value, 1);
  return id !== null && id <= MAX_ID ? id : null;
}

const MAX_TEXT_LENGTH = 300;
export const MAX_GENRES = 20;

/** Third-party text bounded before it is stored: at most 300 characters, no lone surrogates. */
export function boundedText(value: unknown): string | null {
  const trimmed = text(value);
  return trimmed === null
    ? null
    : trimmed.slice(0, MAX_TEXT_LENGTH).replace(/\p{Surrogate}/gu, '\uFFFD');
}

/** `boundedText` without control or format characters (bidi overrides, zero-width, newlines). */
export function boundedPlainText(value: unknown): string | null {
  return typeof value === 'string'
    ? boundedText(value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
    : null;
}

/** A count from a source (favourites, members): 0 to the int4 maximum, or null. */
export function int4Count(value: unknown): number | null {
  const count = integer(value);
  return count !== null && count <= MAX_ID ? count : null;
}

export function boundedTexts(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .map(boundedText)
        .filter((item) => item !== null)
        .slice(0, MAX_GENRES)
    : [];
}

const MAX_IMAGE_URL_LENGTH = 2_048;

/**
 * Only the canonical form of an https URL is accepted (the parser's own `href` must equal the
 * text), so backslashes, `@` tricks, escaped dots, tabs and the like are rejected rather than
 * rewritten; no credentials, no port.
 */
function imageUrlOn(value: unknown, domains: readonly string[]): string | null {
  const url = text(value);
  if (
    url === null ||
    url.length > MAX_IMAGE_URL_LENGTH ||
    !url.startsWith('https://') ||
    !URL.canParse(url)
  ) {
    return null;
  }
  const parsed = new URL(url);
  const onDomain = domains.some(
    (domain) =>
      parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`),
  );
  return parsed.protocol === 'https:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === '' &&
    onDomain &&
    parsed.href === url
    ? url
    : null;
}

/** An https URL on anilist.co or one of its subdomains (its CDN), or null. */
export function anilistImageUrl(value: unknown): string | null {
  return imageUrlOn(value, ['anilist.co']);
}

/** An https URL on myanimelist.net or one of its subdomains (its CDN), or null. */
export function myanimelistImageUrl(value: unknown): string | null {
  return imageUrlOn(value, ['myanimelist.net']);
}

const IMAGE_CHECK: Readonly<
  Record<AnimeDataSource, (value: unknown) => string | null>
> = {
  anilist: anilistImageUrl,
  jikan: myanimelistImageUrl,
};

/** The image check for the source that supplied the URL. */
export function sourceImageUrl(
  source: AnimeDataSource,
  value: unknown,
): string | null {
  return IMAGE_CHECK[source](value);
}

/** A score out of 100 above zero (0 is AniList's "unrated"), or null. */
export function percentScore(value: unknown): number | null {
  const score = finite(value);
  return score !== null && score > 0 && score <= 100 ? score : null;
}

/** { year, month, day } with each part optional except the year. */
export function partialDate(value: unknown): PartialDate | null {
  const parts = record(value);
  const year = integer(parts.year, 1);
  if (year === null) return null;
  const month = integer(parts.month, 1);
  const day = integer(parts.day, 1);
  return {
    year,
    month: month !== null && month <= 12 ? month : null,
    day: day !== null && day <= 31 ? day : null,
  };
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
    (entity, name: string) => {
      if (name.startsWith('#')) {
        const code =
          name[1]?.toLowerCase() === 'x'
            ? Number.parseInt(name.slice(2), 16)
            : Number.parseInt(name.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      const key = name.toLowerCase();
      return Object.hasOwn(NAMED_ENTITIES, key)
        ? (NAMED_ENTITIES[key] ?? entity)
        : entity;
    },
  );
}

/** Matches SYNOPSIS_MAX_CHARS in apps/web/src/anime/overview-facts.ts. */
const SYNOPSIS_MAX_RAW_CHARS = 20_000;

const BREAK_TAG = /^br\s*\/?$/i;
const PARAGRAPH_END_TAG = /^\/p\s*$/i;
const RAW_TEXT_TAG = /^(script|style)\b/i;

/** Index just past the closing tag of `name` at or after `from`, or -1. */
function rawTextEnd(html: string, name: string, from: number): number {
  const closer = new RegExp(`</${name}\\s*>`, 'gi');
  closer.lastIndex = from;
  const match = closer.exec(html);
  return match === null ? -1 : match.index + match[0].length;
}

/**
 * Drops tags in one left-to-right pass: <br> becomes a line break, </p> a blank line,
 * script and style lose their content, every other tag disappears. A '<' that does not
 * open a tag (no '>' after it, or another '<' first) stays as text. Linear in the input, whatever it contains.
 */
export function stripTags(html: string): string {
  let out = '';
  let index = 0;
  const noCloserAhead = new Set<string>();
  // The last '>' found, reused while it is still ahead: keeps a run of '<' linear.
  let gt = -1;
  while (index < html.length) {
    const lt = html.indexOf('<', index);
    if (lt === -1) {
      out += html.slice(index);
      break;
    }
    out += html.slice(index, lt);
    if (gt < lt + 1) gt = html.indexOf('>', lt + 1);
    if (gt === -1) {
      out += html.slice(lt);
      break;
    }
    // A stray '<' (as in "HP < 10") is text; the tag, if any, starts at the next one.
    const innerLt = html.indexOf('<', lt + 1);
    if (innerLt !== -1 && innerLt < gt) {
      out += '<';
      index = lt + 1;
      continue;
    }
    const inner = html.slice(lt + 1, gt);
    index = gt + 1;
    if (BREAK_TAG.test(inner)) {
      out += '\n';
    } else if (PARAGRAPH_END_TAG.test(inner)) {
      out += '\n\n';
    } else {
      const raw = RAW_TEXT_TAG.exec(inner);
      const name = raw?.[1]?.toLowerCase();
      if (name !== undefined && !noCloserAhead.has(name)) {
        const end = rawTextEnd(html, name, gt + 1);
        if (end === -1) noCloserAhead.add(name);
        else index = end;
      }
    }
  }
  return out;
}

/**
 * The first 20,000 characters, ending on a whole character, tag and entity: a cut that fell
 * inside a surrogate pair, an unterminated tag ("<b") or entity ("&am") drops that tail.
 */
function cutRaw(value: string): string {
  if (value.length <= SYNOPSIS_MAX_RAW_CHARS) return value;
  let raw = value.slice(0, SYNOPSIS_MAX_RAW_CHARS);
  const last = raw.charCodeAt(raw.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) raw = raw.slice(0, -1);
  const tag = raw.lastIndexOf('<');
  if (tag > raw.lastIndexOf('>')) raw = raw.slice(0, tag);
  const entity = raw.lastIndexOf('&');
  if (entity !== -1 && /^&[#\w]*$/.test(raw.slice(entity))) {
    raw = raw.slice(0, entity);
  }
  return raw;
}

/**
 * Source synopses come as HTML (AniList: <br>, <i>, <b>) or plain text (Jikan). We store
 * plain text only: tags dropped, script and style content dropped, entities decoded,
 * paragraphs separated by one blank line. The web app renders it as text, never as HTML.
 * The raw text is cut to 20,000 characters first, before any scan.
 */
export function synopsisText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const plain = decodeEntities(
    stripTags(cutRaw(value).replaceAll('\u0000', '')),
  );
  const paragraphs = plain
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .join('\n'),
    )
    .filter((paragraph) => paragraph !== '');
  return paragraphs.length > 0 ? paragraphs.join('\n\n') : null;
}
