import { load } from 'cheerio';
import type { AnyNode, Element, Text } from 'domhandler';
import { createHash } from 'node:crypto';
import type { HreflangEntry, LinkType } from '../shared/types.ts';
import { normalizeUrl } from './url.ts';

export interface ParsedLink {
  url: string;
  type: LinkType;
  anchor: string;
  alt: string | null;
  nofollow: boolean;
}

export interface ParsedPage {
  title: string | null;
  titleCount: number;
  metaDescription: string | null;
  metaDescriptionCount: number;
  metaRobots: string | null;
  canonical: string | null;
  canonicalCount: number;
  h1: string[];
  h1Count: number;
  h2: string[];
  h2Count: number;
  h1All: string[];
  h2All: string[];
  hreflang: HreflangEntry[];
  lang: string | null;
  wordCount: number;
  hash: string;
  structuredTypes: string[];
  structuredErrors: number;
  jsonLd: string[];
  mixedContent: boolean;
  /** Target of a <meta http-equiv="refresh"> with URL, absolute and normalized. */
  refreshUrl: string | null;
  links: ParsedLink[];
}

const DETAIL_HEADINGS = 20;
const JSON_LD_MAX_CHARS = 20_000;
const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const relTokens = (rel: string | undefined) => (rel ?? '').toLowerCase().split(/\s+/);
/** 'https://schema.org/Product' / 'schema:Product' → 'Product' */
const shortType = (t: string) => t.trim().replace(/^.*[/#:]/, '');

export function parseHtml(html: string, pageUrl: string): ParsedPage {
  const $ = load(html);

  const baseHref = $('base[href]').first().attr('href');
  const base = (baseHref && normalizeUrl(baseHref, pageUrl)) || pageUrl;
  const resolve = (href: string | undefined) => (href === undefined ? null : normalizeUrl(href, base));

  const metaNamed = (name: string) =>
    $('meta[name]')
      .toArray()
      .filter((el) => ($(el).attr('name') ?? '').trim().toLowerCase() === name);
  const linksWithRel = (rel: string) =>
    $('link[rel][href]')
      .toArray()
      .filter((el) => relTokens($(el).attr('rel')).includes(rel));

  const titles = $('head title').toArray();
  const descriptions = metaNamed('description');
  const robots = metaNamed('robots')
    .map((el) => clean($(el).attr('content') ?? '').toLowerCase())
    .filter(Boolean);
  const canonicals = linksWithRel('canonical');

  const headings = (tag: string) => $(tag).toArray().map((el) => clean($(el).text()));
  const h1 = headings('h1');
  const h2 = headings('h2');

  const hreflang: HreflangEntry[] = [];
  for (const el of linksWithRel('alternate')) {
    const lang = $(el).attr('hreflang')?.trim();
    const url = resolve($(el).attr('href'));
    if (lang && url) hreflang.push({ lang, url });
  }

  let refreshUrl: string | null = null;
  for (const el of $('meta[http-equiv]').toArray()) {
    if (($(el).attr('http-equiv') ?? '').trim().toLowerCase() !== 'refresh') continue;
    const m = /url\s*=\s*(.+)$/i.exec($(el).attr('content') ?? '');
    if (m) refreshUrl = resolve(m[1].trim().replace(/^['"]|['"]$/g, ''));
    break;
  }

  // Links
  const links: ParsedLink[] = [];
  const addResource = (type: LinkType, href: string | undefined, alt: string | null = null) => {
    const url = resolve(href);
    if (url) links.push({ url, type, anchor: '', alt, nofollow: false });
  };
  // Document order, so a small maxUrls budget gets a fair mix of pages and resources.
  for (const el of $('a[href], img[src], link[href], script[src], iframe[src]').toArray()) {
    const $el = $(el);
    if (el.name === 'a') {
      const url = resolve($el.attr('href'));
      if (!url) continue;
      const anchor = clean($el.text()) || clean($el.find('img[alt]').first().attr('alt') ?? '');
      links.push({ url, type: 'a', anchor, alt: null, nofollow: relTokens($el.attr('rel')).includes('nofollow') });
    } else if (el.name === 'img') {
      addResource('img', $el.attr('src'), $el.attr('alt')?.trim() ?? null);
    } else if (el.name === 'link') {
      if (relTokens($el.attr('rel')).includes('stylesheet')) addResource('css', $el.attr('href'));
    } else if (el.name === 'script') {
      addResource('js', $el.attr('src'));
    } else {
      addResource('iframe', $el.attr('src'));
    }
  }

  const mixedContent =
    pageUrl.startsWith('https:') && links.some((l) => l.type !== 'a' && l.url.startsWith('http:'));

  // Structured data
  const types = new Set<string>();
  const jsonLd: string[] = [];
  let structuredErrors = 0;
  for (const el of $('script[type]').toArray()) {
    if (!($(el).attr('type') ?? '').trim().toLowerCase().startsWith('application/ld+json')) continue;
    const raw = $(el).text();
    jsonLd.push(raw.trim().slice(0, JSON_LD_MAX_CHARS));
    const json = raw
      .replace(/^\s*(?:<!--|(?:\/\/\s*)?<!\[CDATA\[)/, '')
      .replace(/(?:-->|(?:\/\/\s*)?\]\]>)\s*$/, '');
    try {
      collectJsonLdTypes(JSON.parse(json), types);
    } catch {
      structuredErrors++;
    }
  }
  for (const el of $('[itemtype]').toArray()) {
    for (const t of ($(el).attr('itemtype') ?? '').split(/\s+/)) {
      const name = shortType(t);
      if (name) types.add(name);
    }
  }

  // Visible text
  const parts: string[] = [];
  const body = $('body').get(0);
  collectText(body ? body.children : $.root().get(0)?.children ?? [], parts);
  const text = clean(parts.join(' '));
  const wordCount = text ? text.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;

  return {
    title: titles.length ? clean($(titles[0]).text()) : null,
    titleCount: titles.length,
    metaDescription: descriptions.length ? clean($(descriptions[0]).attr('content') ?? '') : null,
    metaDescriptionCount: descriptions.length,
    metaRobots: robots.length ? robots.join(', ') : null,
    canonical: canonicals.length ? resolve($(canonicals[0]).attr('href')) : null,
    canonicalCount: canonicals.length,
    h1: h1.slice(0, 2),
    h1Count: h1.length,
    h2: h2.slice(0, 2),
    h2Count: h2.length,
    h1All: h1.slice(0, DETAIL_HEADINGS),
    h2All: h2.slice(0, DETAIL_HEADINGS),
    hreflang,
    lang: $('html').attr('lang')?.trim() || null,
    wordCount,
    hash: createHash('sha1').update(text).digest('hex').slice(0, 16),
    structuredTypes: [...types],
    structuredErrors,
    jsonLd,
    mixedContent,
    refreshUrl,
    links,
  };
}

function collectText(nodes: AnyNode[], out: string[]): void {
  for (const node of nodes) {
    // domhandler types `type` as an enum, compare as plain strings
    const type = node.type as string;
    if (type === 'text') out.push((node as Text).data);
    else if (type === 'tag' && !SKIP_TEXT_TAGS.has((node as Element).name)) collectText((node as Element).children, out);
  }
}

/** @type of top-level objects, arrays and @graph members (not of nested properties). */
function collectJsonLdTypes(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectJsonLdTypes(v, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  const t = obj['@type'];
  for (const name of Array.isArray(t) ? t : [t]) {
    if (typeof name === 'string' && shortType(name)) out.add(shortType(name));
  }
  if (obj['@graph']) collectJsonLdTypes(obj['@graph'], out);
}
