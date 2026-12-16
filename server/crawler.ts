import { STATUS_CODES } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import robotsParser from 'robots-parser';
import { DEFAULT_CONFIG, MAX_URLS_HARD_LIMIT } from '../shared/types.ts';
import type { CrawlConfig, CrawlStats, IndexabilityReason, Kind, LinkType, UrlRecord } from '../shared/types.ts';
import { parseHtml } from './parse.ts';
import type { ParsedPage } from './parse.ts';
import { blankRecord } from './store.ts';
import type { CrawlStore, Detail, QueueItem } from './store.ts';
import {
  hostOf,
  kindFromContentType,
  kindFromExtension,
  makeInternalCheck,
  normalizeUrl,
  normalizeUserUrl,
  resolveKind,
} from './url.ts';

type Robots = ReturnType<typeof robotsParser>;

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 512 * 1024;
const MAX_SITEMAP_FILES = 50;
const MAX_SITEMAP_URLS = 200_000;
/** Sitemap-only URLs become rows in small batches, so their link-found children keep priority. */
const SITEMAP_BATCH = 50;
/** Waiting rows loaded from the queue table at once. */
const QUEUE_BUFFER = 64;
/** Counters and stats are written in batches at this interval. */
const FLUSH_INTERVAL_MS = 1500;
const RATE_WINDOW_MS = 5000;
const ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

export class ConfigError extends Error {}

/** Merges client input with defaults, clamps numbers, normalizes URLs. Throws ConfigError. */
export function buildConfig(input: unknown): CrawlConfig {
  if (!input || typeof input !== 'object') throw new ConfigError('Crawl-Konfiguration fehlt.');
  const c = { ...DEFAULT_CONFIG, ...(input as Partial<CrawlConfig>) };
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean) : [];
  const mode = c.mode === 'list' ? 'list' : 'spider';

  const startUrl = normalizeUserUrl(String(c.startUrl ?? '')) ?? '';
  let listUrls: string[] = [];
  if (mode === 'spider') {
    if (!startUrl) throw new ConfigError('Ungültige Start-URL. Bitte eine Adresse wie https://example.com angeben.');
  } else {
    listUrls = [...new Set(strings(c.listUrls).map(normalizeUserUrl).filter((u): u is string => u !== null))];
    if (!listUrls.length) throw new ConfigError('Die URL-Liste enthält keine gültige URL.');
  }

  return {
    mode,
    startUrl,
    listUrls,
    maxUrls: Math.round(num(c.maxUrls, 1, MAX_URLS_HARD_LIMIT, DEFAULT_CONFIG.maxUrls)),
    maxDepth: c.maxDepth === null || c.maxDepth === undefined ? null : Math.round(num(c.maxDepth, 0, 10000, 0)),
    concurrency: Math.round(num(c.concurrency, 1, 20, DEFAULT_CONFIG.concurrency)),
    maxUrlsPerSecond:
      c.maxUrlsPerSecond === null || !(Number(c.maxUrlsPerSecond) > 0) ? null : num(c.maxUrlsPerSecond, 0.1, 1000, 1),
    userAgent: typeof c.userAgent === 'string' && c.userAgent.trim() ? c.userAgent.trim() : DEFAULT_CONFIG.userAgent,
    respectRobots: Boolean(c.respectRobots),
    followNofollow: Boolean(c.followNofollow),
    crawlSubdomains: Boolean(c.crawlSubdomains),
    checkExternal: Boolean(c.checkExternal),
    checkImages: Boolean(c.checkImages),
    checkResources: Boolean(c.checkResources),
    crawlSitemaps: Boolean(c.crawlSitemaps),
    include: strings(c.include),
    exclude: strings(c.exclude),
    timeoutMs: Math.round(num(c.timeoutMs, 1000, 120_000, DEFAULT_CONFIG.timeoutMs)),
  };
}

interface FetchResult {
  status: number;
  statusText: string;
  headers: Headers | null;
  contentType: string;
  location: string | null;
  /** Only for internal HTML. */
  body: Uint8Array | null;
  size: number;
  responseTime: number;
  error: string | null;
  retry: boolean;
}

export class Crawler {
  readonly store: CrawlStore;
  private readonly cfg: CrawlConfig;
  private readonly isInternal: (url: string) => boolean;
  private readonly include: RegExp[];
  private readonly exclude: RegExp[];
  private readonly robotsAgent: string;
  private readonly minInterval: number;
  private readonly abort = new AbortController();

  /** Next waiting rows from the urls table; `cursor` = highest row id loaded so far. */
  private buffer: QueueItem[] = [];
  private bufferHead = 0;
  private cursor = 0;
  private waiting = 0;
  private inFlight = 0;

  /** Sitemap id up to which sitemap-only URLs have been turned into rows. */
  private sitemapCursor = 0;
  private sitemapLoading = false;

  private readonly robots = new Map<string, Promise<Robots | null>>();
  private wakers: (() => void)[] = [];
  private nextSlot = 0;
  private activeSince = 0;
  private elapsedBefore = 0;
  private doneTimes: number[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  /** This crawler gave up its crawl (shutdown, delete, database error) and writes nothing more. */
  disposed = false;

  /** Called when the crawler changes the status on its own account: end (finished, or stopped via stop()) or pause after a database error. */
  onChange: ((crawler: Crawler) => void) | null = null;

  constructor(store: CrawlStore) {
    this.store = store;
    this.cfg = store.config;
    const hosts = this.cfg.mode === 'spider' ? [hostOf(this.cfg.startUrl)] : this.cfg.listUrls.map(hostOf);
    this.isInternal = makeInternalCheck(hosts, this.cfg.crawlSubdomains);
    this.include = compilePatterns(this.cfg.include);
    this.exclude = compilePatterns(this.cfg.exclude);
    this.robotsAgent = robotsAgentToken(this.cfg.userAgent);
    this.minInterval = this.cfg.maxUrlsPerSecond ? 1000 / this.cfg.maxUrlsPerSecond : 0;
  }

  private get active(): boolean {
    return !this.disposed && (this.store.status === 'running' || this.store.status === 'paused');
  }

  private get halted(): boolean {
    return this.disposed || this.store.status === 'stopped';
  }

  /** Starts a new crawl (empty crawl file). */
  start(): void {
    const { store } = this;
    store.attach();
    store.status = 'running';
    store.stats.startedAt ??= Date.now();
    this.activeSince = Date.now();
    store.tx(() => {
      if (this.cfg.mode === 'spider') this.discover(this.cfg.startUrl, 0, true, 'html');
      else for (const url of this.cfg.listUrls) this.discover(url, 0, true, 'html');
    });
    this.run();
  }

  /** Continues a paused crawl from its file (e.g. after a restart): runtime state comes from the DB. */
  resumeSaved(): void {
    const { store } = this;
    store.attach();
    this.waiting = store.countWaiting();
    this.elapsedBefore = store.stats.elapsedMs;
    this.activeSince = Date.now();
    store.status = 'running';
    store.stats.finishedAt = null;
    this.run();
  }

  private run(): void {
    // Sitemaps are (re)read on every run; known URLs are ignored, so a resumed crawl just catches up.
    if (this.cfg.mode === 'spider' && this.cfg.crawlSitemaps) void this.loadSitemaps();
    this.persist();
    this.flushTimer = setInterval(() => this.persist(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
    for (let i = 0; i < this.cfg.concurrency; i++) void this.worker();
  }

  pause(): void {
    if (this.store.status !== 'running') return;
    this.elapsedBefore += Date.now() - this.activeSince;
    this.store.status = 'paused';
    this.persist();
  }

  resume(): void {
    if (this.store.status !== 'paused') return;
    this.activeSince = Date.now();
    this.store.status = 'running';
    this.persist();
    this.wakeAll();
    this.checkIdle();
  }

  stop(): void {
    if (this.active) this.finish('stopped');
  }

  /**
   * Gives up the crawl without finishing it (shutdown, delete, database error): pauses it,
   * aborts all requests and writes nothing afterwards. Unfinished rows stay waiting.
   * `save` = flush first; after a database error the file keeps its last commit instead.
   */
  dispose(save = true): void {
    if (this.disposed) return;
    if (this.active) {
      const s = this.store.stats;
      if (this.store.status === 'running') this.elapsedBefore += Date.now() - this.activeSince;
      this.store.status = 'paused';
      s.elapsedMs = this.elapsedBefore;
      s.queued = this.waiting + this.inFlight;
      s.urlsPerSecond = 0;
      if (save) {
        try {
          this.store.flush();
        } catch (err) {
          console.error(`Crawl ${this.store.id} konnte nicht gesichert werden:`, err);
        }
      }
    }
    this.disposed = true;
    this.stopTimer();
    this.abort.abort();
    this.wakeAll();
  }

  /** A write failed (disk full, I/O error): pause; resume rebuilds the crawl from its last commit. */
  private fatal(err: unknown): void {
    console.error(`Datenbankfehler, Crawl ${this.store.id} wird pausiert:`, err);
    this.dispose(false);
    this.notify();
  }

  private notify(): void {
    try {
      this.onChange?.(this);
    } catch (err) {
      console.error(err);
    }
  }

  /** Writes counters and stats; called regularly and on every status change. */
  private persist(): void {
    if (this.disposed) return;
    try {
      this.stats();
      this.store.flush();
    } catch (err) {
      this.fatal(err);
    }
  }

  private stopTimer(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = null;
  }

  stats(): CrawlStats {
    const s = this.store.stats;
    if (!this.active) return s;
    const now = Date.now();
    const running = this.store.status === 'running';
    s.elapsedMs = this.elapsedBefore + (running ? now - this.activeSince : 0);
    s.queued = this.waiting + this.inFlight;
    this.pruneDoneTimes(now);
    const windowMs = Math.min(RATE_WINDOW_MS, Math.max(1000, s.elapsedMs));
    s.urlsPerSecond = running ? Math.round((this.doneTimes.length / windowMs) * 10000) / 10 : 0;
    return s;
  }

  // ───────────────────────────── queue & workers ─────────────────────────────

  private wakeAll(): void {
    const wakers = this.wakers;
    this.wakers = [];
    for (const wake of wakers) wake();
  }

  private idle(): Promise<void> {
    return new Promise((resolve) => this.wakers.push(resolve));
  }

  /** Smallest waiting row id that is not in flight. New rows always get larger ids than the cursor. */
  private next(): QueueItem | undefined {
    if (this.bufferHead >= this.buffer.length) {
      if (this.waiting <= 0) return undefined;
      try {
        this.buffer = this.store.queueAfter(this.cursor, QUEUE_BUFFER);
      } catch (err) {
        this.fatal(err);
        return undefined;
      }
      this.bufferHead = 0;
      if (!this.buffer.length) {
        this.waiting = 0; // the table is the truth
        return undefined;
      }
      this.cursor = this.buffer[this.buffer.length - 1].id;
    }
    this.waiting--;
    return this.buffer[this.bufferHead++];
  }

  private async worker(): Promise<void> {
    while (this.active) {
      if (this.store.status === 'paused') {
        await this.idle();
        continue;
      }
      const item = this.next();
      if (item === undefined) {
        this.checkIdle();
        // checkIdle may have queued sitemap URLs; only sleep if there is really nothing to do
        if (this.active && this.store.status === 'running' && this.waiting === 0) await this.idle();
        continue;
      }
      this.inFlight++;
      try {
        await this.throttle();
        if (!this.halted) await this.process(item);
      } catch (err) {
        if (!this.halted) this.failed(item, err);
      } finally {
        this.inFlight--;
        this.wakeAll();
        this.checkIdle();
      }
    }
  }

  /** Last line of defence: one broken URL must never take the crawl down. */
  private failed(item: QueueItem, err: unknown): void {
    if (isDbError(err)) {
      this.fatal(err);
      return;
    }
    if (this.store.isDone(item.id)) return;
    const row = blankRecord(item);
    row.statusText = shorten(`Interner Fehler: ${errorMessage(err)}`);
    try {
      this.store.tx(() => this.complete(row, null));
    } catch (e) {
      this.fatal(e);
    }
  }

  private async throttle(): Promise<void> {
    if (!this.minInterval) return;
    const now = Date.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + this.minInterval;
    if (at > now) await sleep(at - now);
  }

  /** Nothing waiting and nothing in flight: feed in sitemap-only URLs, otherwise finish. */
  private checkIdle(): void {
    if (this.disposed || this.store.status !== 'running' || this.inFlight > 0 || this.waiting > 0) return;
    let queued: boolean;
    try {
      queued = this.queueSitemapBatch();
    } catch (err) {
      this.fatal(err);
      return;
    }
    if (queued || this.sitemapLoading) return;
    this.finish('finished');
  }

  /** Creates rows (depth null) for the next sitemap URLs that were not found via links. */
  private queueSitemapBatch(): boolean {
    const { store } = this;
    let added = 0;
    store.tx(() => {
      for (;;) {
        const batch = store.sitemapAfter(this.sitemapCursor, 256);
        if (!batch.length) return;
        for (const entry of batch) {
          if (entry.has) {
            this.sitemapCursor = entry.id;
            continue;
          }
          if (added >= SITEMAP_BATCH) return;
          if (store.rowCount >= this.cfg.maxUrls) {
            store.stats.limitReached = true;
            return;
          }
          this.sitemapCursor = entry.id;
          store.addRow(entry.url, 'internal', kindFromExtension(entry.url) ?? 'html', null);
          this.waiting++;
          added++;
        }
      }
    });
    if (added) this.wakeAll();
    return added > 0;
  }

  private finish(status: 'finished' | 'stopped'): void {
    const s = this.store.stats;
    const now = Date.now();
    if (this.store.status === 'running') this.elapsedBefore += now - this.activeSince;
    this.store.status = status;
    s.finishedAt = now;
    s.elapsedMs = this.elapsedBefore;
    s.queued = 0;
    s.urlsPerSecond = 0;
    this.buffer = [];
    this.bufferHead = this.waiting = 0;
    this.stopTimer();
    this.abort.abort();
    this.wakeAll();
    try {
      this.store.flush();
    } catch (err) {
      console.error(`Crawl ${this.store.id} konnte nicht gespeichert werden:`, err);
    }
    this.notify();
  }

  // ───────────────────────────── discovery ─────────────────────────────

  private isExcluded(url: string): boolean {
    if (this.include.length && !this.include.some((re) => re.test(url))) return true;
    return this.exclude.some((re) => re.test(url));
  }

  /**
   * Returns the row id of `url`, creating a new waiting row if `create` is set.
   * `depth` is the depth this reference would give the URL (null = not via a link path).
   */
  private discover(url: string, depth: number | null, create: boolean, hint: Kind): number | undefined {
    const { store } = this;
    const existing = store.lookup(url);
    if (existing !== undefined) {
      if (depth !== null) store.lowerDepth(existing, depth);
      return existing;
    }
    if (!create) return undefined;
    if (store.rowCount >= this.cfg.maxUrls) {
      store.stats.limitReached = true;
      return undefined;
    }
    const scope = this.isInternal(url) ? 'internal' : 'external';
    const id = store.addRow(url, scope, kindFromExtension(url) ?? hint, depth);
    this.waiting++;
    this.wakeAll();
    return id;
  }

  // ───────────────────────────── processing one URL ─────────────────────────────

  private async process(item: QueueItem): Promise<void> {
    const { store } = this;
    const row = blankRecord(item);
    const internal = row.scope === 'internal';

    if (internal && this.cfg.respectRobots) {
      const robots = await this.robotsFor(row.url);
      if (this.halted) return;
      if (robots?.isAllowed(row.url, this.robotsAgent) === false) {
        row.blocked = true;
        row.statusText = 'Blocked by robots.txt';
        store.tx(() => this.complete(row, null));
        return;
      }
    }

    let res = await this.fetchUrl(row.url, internal);
    if (res.retry && !this.halted) res = await this.fetchUrl(row.url, internal);
    if (this.halted) return;

    row.responseTime = res.responseTime;
    if (res.error !== null || !res.headers) {
      row.status = 0;
      row.statusText = res.error ?? 'Fehler';
      store.tx(() => this.complete(row, null));
      return;
    }

    row.status = res.status;
    row.statusText = res.statusText || STATUS_CODES[res.status] || '';
    row.contentType = res.contentType;
    row.size = res.size;
    row.xRobotsTag = res.headers.get('x-robots-tag')?.toLowerCase() ?? null;
    row.hsts = res.headers.has('strict-transport-security');
    row.kind = resolveKind(res.contentType, res.status, row.url, row.kind);
    const detail: Detail = { headers: headerRecord(res.headers), h1All: [], h2All: [], jsonLd: [] };

    let page: ParsedPage | null = null;
    if (res.body) {
      try {
        page = parseHtml(decodeHtml(res.body, res.contentType), row.url);
      } catch (err) {
        console.warn(`Parse-Fehler bei ${row.url}:`, errorMessage(err));
      }
    }

    // The row, the rows it discovers, its edges and details: one transaction.
    const location = res.location;
    store.tx(() => {
      if (location !== null) {
        row.redirectUrl = normalizeUrl(location, row.url);
        if (row.redirectUrl) this.linkRedirect(row, row.redirectUrl);
      }
      if (page) this.applyPage(row, page, detail);
      this.complete(row, detail);
    });
  }

  private complete(row: UrlRecord, detail: Detail | null): void {
    row.indexabilityReason = indexability(row);
    row.indexable = row.indexabilityReason === 'ok';
    this.store.finishRow(row, detail);
    const now = Date.now();
    this.doneTimes.push(now);
    this.pruneDoneTimes(now);
  }

  private pruneDoneTimes(now: number): void {
    let drop = 0;
    while (drop < this.doneTimes.length && this.doneTimes[drop] < now - RATE_WINDOW_MS) drop++;
    if (drop) this.doneTimes.splice(0, drop);
  }

  private applyPage(row: UrlRecord, page: ParsedPage, detail: Detail): void {
    row.title = page.title;
    row.titleCount = page.titleCount;
    row.metaDescription = page.metaDescription;
    row.metaDescriptionCount = page.metaDescriptionCount;
    row.h1 = page.h1;
    row.h1Count = page.h1Count;
    row.h2 = page.h2;
    row.h2Count = page.h2Count;
    row.metaRobots = page.metaRobots;
    row.canonical = page.canonical;
    row.canonicalCount = page.canonicalCount;
    row.hreflang = page.hreflang;
    row.lang = page.lang;
    row.wordCount = page.wordCount;
    row.hash = page.hash;
    row.structuredTypes = page.structuredTypes;
    row.structuredErrors = page.structuredErrors;
    row.mixedContent = page.mixedContent;
    detail.h1All = page.h1All;
    detail.h2All = page.h2All;
    detail.jsonLd = page.jsonLd;

    const internalTargets = new Set<string>();
    const externalTargets = new Set<string>();
    for (const link of page.links) {
      if (link.type === 'a') (this.isInternal(link.url) ? internalTargets : externalTargets).add(link.url);
    }
    row.outlinks = internalTargets.size;
    row.externalOutlinks = externalTargets.size;

    if (page.refreshUrl && !row.redirectUrl) {
      row.redirectUrl = page.refreshUrl;
      this.linkRedirect(row, page.refreshUrl);
    }
    if (this.cfg.mode === 'spider') this.followLinks(row, page);
  }

  private linkRedirect(source: UrlRecord, target: string): void {
    if (this.cfg.mode !== 'spider') return;
    if (this.isInternal(target) && this.isExcluded(target)) return;
    // Redirect targets inherit the source depth and are always checked, even external ones.
    const to = this.discover(target, this.store.depthOf(source.id), true, source.kind);
    if (to !== undefined) this.store.addEdge(source.id, to, 'redirect', '', null, false);
  }

  private followLinks(source: UrlRecord, page: ParsedPage): void {
    const { store, cfg } = this;
    const id = source.id;
    const sourceDepth = store.depthOf(id);
    const depth = sourceDepth === null ? null : sourceDepth + 1;
    const tooDeep = depth !== null && cfg.maxDepth !== null && depth > cfg.maxDepth;
    const pageNofollow = hasRobotsToken(source.metaRobots, 'nofollow') || hasRobotsToken(source.xRobotsTag, 'nofollow');

    const seen = new Set<string>();
    const targets = new Set<number>(); // distinct targets → inlinks
    for (const link of page.links) {
      const internal = this.isInternal(link.url);
      if (internal && this.isExcluded(link.url)) continue;
      const key = `${link.type}\n${link.url}\n${link.type === 'img' ? String(link.alt) : link.anchor}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const isPageLink = link.type === 'a' || link.type === 'iframe';
      const nofollow = link.nofollow || (isPageLink && pageNofollow);
      const blockedByNofollow = internal && nofollow && !cfg.followNofollow;
      let create: boolean;
      if (link.type === 'img') create = cfg.checkImages;
      else if (link.type === 'css' || link.type === 'js') create = cfg.checkResources;
      else if (!internal) create = cfg.checkExternal;
      else create = !tooDeep && !blockedByNofollow;

      const to = this.discover(link.url, blockedByNofollow ? null : depth, create, hintFor(link.type));
      if (to === undefined) continue;
      store.addEdge(id, to, link.type, link.anchor, link.alt, nofollow);
      targets.add(to);
      if (link.type === 'img' && !link.alt) store.countMissingAlt(to);
    }
    for (const to of targets) store.countInlink(to);

    if (page.canonical) this.linkMeta(id, page.canonical, 'canonical', '', depth, tooDeep);
    const seenHreflang = new Set<string>();
    for (const h of page.hreflang) {
      const key = `${h.lang}\n${h.url}`;
      if (seenHreflang.has(key)) continue;
      seenHreflang.add(key);
      this.linkMeta(id, h.url, 'hreflang', h.lang, depth, tooDeep);
    }
  }

  /** canonical / hreflang: discovered like page links, but they do not count as inlinks. */
  private linkMeta(id: number, url: string, type: LinkType, anchor: string, depth: number | null, tooDeep: boolean): void {
    const internal = this.isInternal(url);
    if (internal && this.isExcluded(url)) return;
    const create = internal ? !tooDeep : this.cfg.checkExternal;
    const to = this.discover(url, depth, create, 'html');
    if (to !== undefined) this.store.addEdge(id, to, type, anchor, null, false);
  }

  // ───────────────────────────── network ─────────────────────────────

  private signal(): AbortSignal {
    return AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.cfg.timeoutMs)]);
  }

  private async fetchUrl(url: string, internal: boolean): Promise<FetchResult> {
    const started = performance.now();
    let responseTime = 0;
    try {
      const res = await fetch(url, {
        redirect: 'manual',
        signal: this.signal(),
        headers: { 'User-Agent': this.cfg.userAgent, Accept: ACCEPT },
      });
      responseTime = Math.round(performance.now() - started);
      const contentType = res.headers.get('content-type') ?? '';
      const isRedirect = res.status >= 300 && res.status < 400;
      let body: Uint8Array | null = null;
      let size = Number(res.headers.get('content-length')) || 0;
      if (internal && !isRedirect && res.body && kindFromContentType(contentType) === 'html') {
        body = await readLimited(res.body, MAX_HTML_BYTES);
        size = body.length;
      } else {
        await res.body?.cancel().catch(() => {});
      }
      return {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
        contentType,
        location: isRedirect ? res.headers.get('location') : null,
        body,
        size,
        responseTime,
        error: null,
        retry: false,
      };
    } catch (err) {
      const { text, retry } = describeFetchError(err);
      return {
        status: 0,
        statusText: '',
        headers: null,
        contentType: '',
        location: null,
        body: null,
        size: 0,
        responseTime: responseTime || Math.round(performance.now() - started),
        error: text,
        retry,
      };
    }
  }

  /** robots.txt and sitemaps: follows redirects, gunzips .gz files, null on any failure. */
  private async fetchText(url: string, maxBytes: number): Promise<string | null> {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: this.signal(),
        headers: { 'User-Agent': this.cfg.userAgent, Accept: ACCEPT },
      });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      let bytes = await readLimited(res.body, maxBytes);
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, { maxOutputLength: maxBytes });
      return new TextDecoder().decode(bytes);
    } catch {
      return null;
    }
  }

  /** Loads robots.txt once per origin, before the first URL of that origin is fetched. */
  private robotsFor(url: string): Promise<Robots | null> {
    const origin = new URL(url).origin;
    let robots = this.robots.get(origin);
    if (!robots) {
      const robotsUrl = `${origin}/robots.txt`;
      robots = this.fetchText(robotsUrl, MAX_ROBOTS_BYTES).then((text) => (text === null ? null : robotsParser(robotsUrl, text)));
      this.robots.set(origin, robots);
    }
    return robots;
  }

  private async loadSitemaps(): Promise<void> {
    this.sitemapLoading = true;
    try {
      const start = this.cfg.startUrl;
      const robots = await this.robotsFor(start);
      const queue = (robots?.getSitemaps() ?? [])
        .map((u) => normalizeUrl(u, start))
        .filter((u): u is string => u !== null);
      if (!queue.length) queue.push(new URL('/sitemap.xml', start).href);
      const seen = new Set<string>();
      while (queue.length && seen.size < MAX_SITEMAP_FILES) {
        const url = queue.shift()!;
        if (seen.has(url)) continue;
        seen.add(url);
        const xml = await this.fetchText(url, MAX_SITEMAP_BYTES);
        if (this.halted) return;
        if (!xml) continue;
        const locs = extractLocs(xml);
        if (/<(?:\w+:)?sitemapindex[\s>]/i.test(xml)) {
          for (const loc of locs) {
            const child = normalizeUrl(loc);
            if (child) queue.push(child);
          }
        } else {
          const urls: string[] = [];
          for (const loc of locs) {
            const u = normalizeUrl(loc);
            if (u && this.isInternal(u) && !this.isExcluded(u)) urls.push(u);
          }
          // Only remembered; rows already discovered via links get marked.
          this.store.addSitemapUrls(urls, MAX_SITEMAP_URLS);
          this.checkIdle(); // an otherwise idle crawl can start on these right away
        }
      }
    } catch (err) {
      if (isDbError(err)) this.fatal(err);
      else console.warn('Sitemaps konnten nicht geladen werden:', errorMessage(err));
    } finally {
      this.sitemapLoading = false;
      this.checkIdle();
    }
  }
}

// ───────────────────────────── helpers ─────────────────────────────

function compilePatterns(patterns: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns) {
    try {
      out.push(new RegExp(p));
    } catch {
      // invalid patterns are ignored
    }
  }
  return out;
}

function robotsAgentToken(userAgent: string): string {
  if (/googlebot/i.test(userAgent)) return 'Googlebot';
  if (/bingbot/i.test(userAgent)) return 'bingbot';
  if (/screamingdog/i.test(userAgent)) return 'ScreamingDog';
  return '*';
}

function hintFor(type: LinkType): Kind {
  if (type === 'img') return 'image';
  if (type === 'css') return 'css';
  if (type === 'js') return 'js';
  return 'html';
}

/** 'none' implies both noindex and nofollow. */
function hasRobotsToken(value: string | null, token: 'noindex' | 'nofollow'): boolean {
  if (!value) return false;
  const tokens = value.split(/[\s,:]+/);
  return tokens.includes(token) || tokens.includes('none');
}

function indexability(row: UrlRecord): IndexabilityReason {
  if (row.blocked) return 'blocked';
  if (row.status === 0) return 'no-response';
  if ((row.status >= 300 && row.status < 400) || row.redirectUrl) return 'redirect';
  if (row.status >= 400 && row.status < 500) return 'client-error';
  if (row.status >= 500) return 'server-error';
  if (hasRobotsToken(row.metaRobots, 'noindex') || hasRobotsToken(row.xRobotsTag, 'noindex')) return 'noindex';
  if (row.canonical && row.canonical !== row.url) return 'canonicalised';
  return 'ok';
}

async function readLimited(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;
  while (!done && total < max) {
    const r = await reader.read();
    done = r.done;
    if (r.value) {
      chunks.push(r.value);
      total += r.value.length;
    }
  }
  if (!done) await reader.cancel().catch(() => {});
  const bytes = Buffer.concat(chunks);
  return bytes.length > max ? bytes.subarray(0, max) : bytes;
}

/** Charset: BOM, then Content-Type header, then <meta> in the first bytes, else UTF-8. */
function decodeHtml(bytes: Uint8Array, contentType: string): string {
  let charset: string | undefined;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) charset = 'utf-8';
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be';
  charset ??= /charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 4096)).toString('latin1');
    charset = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1];
    // a <meta> claiming UTF-16 in an ASCII-readable document is wrong by definition
    if (charset && /^utf-?16/i.test(charset)) charset = 'utf-8';
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function extractLocs(xml: string): string[] {
  const locs: string[] = [];
  for (const m of xml.matchAll(/<(?:\w+:)?loc>([\s\S]*?)<\/(?:\w+:)?loc>/gi)) {
    const value = m[1]
      .replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')
      .trim()
      .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
        const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
        const lower = e.toLowerCase();
        if (lower in named) return named[lower];
        return String.fromCodePoint(lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10));
      });
    if (value) locs.push(value);
  }
  return locs;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Errors thrown by node:sqlite (disk full, I/O, closed database). */
function isDbError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'ERR_SQLITE_ERROR' || code === 'ERR_INVALID_STATE';
}

/** Response headers; repeated names are joined with ", " (set-cookie arrives separately). */
function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const [name, value] of headers) out[name] = Object.hasOwn(out, name) ? `${out[name]}, ${value}` : value;
  return out;
}

function shorten(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeFetchError(err: unknown): { text: string; retry: boolean } {
  const e = err as { name?: string; message?: string; code?: string; cause?: unknown };
  if (e?.name === 'TimeoutError') return { text: 'Timeout', retry: false };
  if (e?.name === 'AbortError') return { text: 'Abgebrochen', retry: false };
  // undici wraps the socket error in `cause`; happy-eyeballs failures arrive as AggregateError
  const cause = (e?.cause ?? e) as { code?: string; message?: string; errors?: { code?: string }[] };
  const code = cause?.code ?? cause?.errors?.[0]?.code ?? '';
  const message = cause?.message || e?.message || String(err);
  if (/TIMEOUT|ETIMEDOUT/i.test(code)) return { text: 'Timeout', retry: false };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') return { text: 'DNS-Fehler', retry: true };
  if (code === 'ECONNREFUSED') return { text: 'Verbindung abgelehnt', retry: true };
  if (code === 'ECONNRESET') return { text: 'Verbindung zurückgesetzt', retry: true };
  if (/CERT|SSL|TLS/i.test(code) || /certificate|ssl|tls/i.test(message)) return { text: 'TLS-Fehler', retry: true };
  return { text: shorten(message), retry: true };
}
