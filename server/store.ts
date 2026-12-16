import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { DETAIL_LINK_LIMIT, SYNC_PAGE_SIZE } from '../shared/types.ts';
import type {
  CrawlConfig,
  CrawlMode,
  CrawlStats,
  CrawlStatus,
  IndexabilityReason,
  Kind,
  LinkRow,
  LinkType,
  RedirectHop,
  SavedCrawl,
  Scope,
  UrlDetail,
  UrlRecord,
} from '../shared/types.ts';
import { hostOf } from './url.ts';

/**
 * One SQLite file per crawl: <data>/crawls/<crawlId>.db (schema: server/schema.sql).
 * Rows, link edges, details and sitemap URLs live only in the file. While a crawler works on
 * a crawl, the store keeps a few bytes per URL in typed arrays (depth, done, counters).
 */

export const DATA_DIR = process.env.SD_DATA_DIR
  ? path.resolve(process.env.SD_DATA_DIR)
  : path.join(import.meta.dirname, '..', 'data');
export const CRAWLS_DIR = path.join(DATA_DIR, 'crawls');
const SCHEMA = readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8');

const EXPORT_BATCH = 5000;
/** Atomic units (one finished URL each) per write transaction at most. */
const COMMIT_EVERY = 100;

export interface Detail {
  headers: Record<string, string>;
  h1All: string[];
  h2All: string[];
  jsonLd: string[];
}

/** A waiting row as the crawler takes it from the queue. */
export interface QueueItem {
  id: number;
  url: string;
  scope: Scope;
  kind: Kind;
}

export function emptyStats(): CrawlStats {
  return {
    crawled: 0,
    queued: 0,
    internal: 0,
    external: 0,
    startedAt: null,
    finishedAt: null,
    elapsedMs: 0,
    urlsPerSecond: 0,
    sitemapUrls: 0,
    limitReached: false,
  };
}

export function newCrawlId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

export const isValidCrawlId = (id: string) => /^[\w-]{1,80}$/.test(id);

const crawlFile = (id: string) => path.join(CRAWLS_DIR, `${id}.db`);

/** Bytes of the crawl file plus its -wal. */
function fileSize(id: string): number {
  let bytes = 0;
  for (const f of [crawlFile(id), `${crawlFile(id)}-wal`]) {
    try {
      bytes += statSync(f).size;
    } catch {
      // no such file
    }
  }
  return bytes;
}

/** In-flight record of a URL being fetched; written to its row once it is finished. */
export function blankRecord(item: QueueItem): UrlRecord {
  return {
    id: item.id,
    v: 0,
    url: item.url,
    scope: item.scope,
    kind: item.kind,
    status: 0,
    statusText: '',
    blocked: false,
    contentType: '',
    redirectUrl: null,
    size: 0,
    responseTime: 0,
    indexable: false,
    indexabilityReason: 'no-response',
    title: null,
    titleCount: 0,
    metaDescription: null,
    metaDescriptionCount: 0,
    h1: [],
    h1Count: 0,
    h2: [],
    h2Count: 0,
    metaRobots: null,
    xRobotsTag: null,
    canonical: null,
    canonicalCount: 0,
    hreflang: [],
    lang: null,
    wordCount: 0,
    hash: '',
    structuredTypes: [],
    structuredErrors: 0,
    mixedContent: false,
    hsts: false,
    depth: null,
    inlinks: 0,
    outlinks: 0,
    externalOutlinks: 0,
    missingAltRefs: 0,
    inSitemap: false,
  };
}

// ───────────────────────────── values in and out ─────────────────────────────

const txt = (s: string) => (s.includes('\u0000') ? s.replaceAll('\u0000', '') : s);
const txtOrNull = (s: string | null) => (s === null ? null : txt(s));
const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'string' ? txt(v) : v));
const list = <T>(text: string): T[] => (text === '[]' ? [] : (JSON.parse(text) as T[]));

interface UrlRow {
  id: number;
  v: number;
  url: string;
  scope: string;
  kind: string;
  status: number;
  status_text: string;
  blocked: number;
  content_type: string;
  redirect_url: string | null;
  size: number;
  response_time: number;
  indexable: number;
  indexability_reason: string;
  title: string | null;
  title_count: number;
  meta_description: string | null;
  meta_description_count: number;
  h1: string;
  h1_count: number;
  h2: string;
  h2_count: number;
  meta_robots: string | null;
  x_robots_tag: string | null;
  canonical: string | null;
  canonical_count: number;
  hreflang: string;
  lang: string | null;
  word_count: number;
  hash: string;
  structured_types: string;
  structured_errors: number;
  mixed_content: number;
  hsts: number;
  depth: number | null;
  inlinks: number;
  outlinks: number;
  external_outlinks: number;
  missing_alt_refs: number;
  in_sitemap: number;
}

const RECORD_COLUMNS = `id, v, url, scope, kind, status, status_text, blocked, content_type, redirect_url, size,
  response_time, indexable, indexability_reason, title, title_count, meta_description, meta_description_count,
  h1, h1_count, h2, h2_count, meta_robots, x_robots_tag, canonical, canonical_count, hreflang, lang, word_count,
  hash, structured_types, structured_errors, mixed_content, hsts, depth, inlinks, outlinks, external_outlinks,
  missing_alt_refs, in_sitemap`;

/** The one place where a urls row becomes a UrlRecord. */
function toRecord(r: UrlRow): UrlRecord {
  return {
    id: r.id,
    v: r.v,
    url: r.url,
    scope: r.scope as Scope,
    kind: r.kind as Kind,
    status: r.status,
    statusText: r.status_text,
    blocked: r.blocked === 1,
    contentType: r.content_type,
    redirectUrl: r.redirect_url,
    size: r.size,
    responseTime: r.response_time,
    indexable: r.indexable === 1,
    indexabilityReason: r.indexability_reason as IndexabilityReason,
    title: r.title,
    titleCount: r.title_count,
    metaDescription: r.meta_description,
    metaDescriptionCount: r.meta_description_count,
    h1: list(r.h1),
    h1Count: r.h1_count,
    h2: list(r.h2),
    h2Count: r.h2_count,
    metaRobots: r.meta_robots,
    xRobotsTag: r.x_robots_tag,
    canonical: r.canonical,
    canonicalCount: r.canonical_count,
    hreflang: list(r.hreflang),
    lang: r.lang,
    wordCount: r.word_count,
    hash: r.hash,
    structuredTypes: list(r.structured_types),
    structuredErrors: r.structured_errors,
    mixedContent: r.mixed_content === 1,
    hsts: r.hsts === 1,
    depth: r.depth,
    inlinks: r.inlinks,
    outlinks: r.outlinks,
    externalOutlinks: r.external_outlinks,
    missingAltRefs: r.missing_alt_refs,
    inSitemap: r.in_sitemap === 1,
  };
}

interface LinkDbRow {
  id: number;
  url: string;
  scope: string;
  type: string;
  anchor: string;
  alt: string | null;
  nofollow: number;
  done: number;
  status: number;
}

const toLinkRow = (r: LinkDbRow): LinkRow => ({
  id: r.id,
  url: r.url,
  scope: r.scope as Scope,
  type: r.type as LinkType,
  anchor: r.anchor,
  alt: r.alt,
  nofollow: r.nofollow === 1,
  status: r.done === 1 ? r.status : null,
});

interface CrawlRow {
  crawl_id: string;
  mode: string;
  start_url: string;
  host: string;
  config: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  elapsed_ms: number;
  url_count: number;
  internal_count: number;
  external_count: number;
  sitemap_urls: number;
  limit_reached: number;
}

function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: 2000 });
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -32000;
    PRAGMA temp_store = MEMORY;`);
  return db;
}

function prepareStatements(db: DatabaseSync) {
  return {
    count: db.prepare('SELECT COUNT(*) AS n FROM urls'),
    // waiting rows have v = 0, so the partial sync index has the maximum
    maxVersion: db.prepare('SELECT COALESCE(MAX(v), 0) AS n FROM urls WHERE done = 1'),
    countWaiting: db.prepare('SELECT COUNT(*) AS n FROM urls WHERE done = 0'),
    lookup: db.prepare('SELECT id FROM urls WHERE url = ?'),
    insert: db.prepare(
      `INSERT INTO urls (url, scope, kind, depth, in_sitemap, indexability_reason)
       VALUES (?1, ?2, ?3, ?4, EXISTS (SELECT 1 FROM sitemap WHERE url = ?1), 'no-response')`,
    ),
    setDepth: db.prepare('UPDATE urls SET depth = ?, v = ? WHERE id = ?'),
    setCounters: db.prepare('UPDATE urls SET inlinks = ?, missing_alt_refs = ?, v = ? WHERE id = ?'),
    finish: db.prepare(
      `UPDATE urls SET v = $v, done = 1, kind = $kind, status = $status, status_text = $statusText,
         blocked = $blocked, content_type = $contentType, redirect_url = $redirectUrl, size = $size,
         response_time = $responseTime, indexable = $indexable, indexability_reason = $reason,
         title = $title, title_count = $titleCount, meta_description = $metaDescription,
         meta_description_count = $metaDescriptionCount, h1 = $h1, h1_count = $h1Count, h2 = $h2,
         h2_count = $h2Count, meta_robots = $metaRobots, x_robots_tag = $xRobotsTag, canonical = $canonical,
         canonical_count = $canonicalCount, hreflang = $hreflang, lang = $lang, word_count = $wordCount,
         hash = $hash, structured_types = $structuredTypes, structured_errors = $structuredErrors,
         mixed_content = $mixedContent, hsts = $hsts, inlinks = $inlinks, outlinks = $outlinks,
         external_outlinks = $externalOutlinks, missing_alt_refs = $missingAltRefs
       WHERE id = $id`,
    ),
    detail: db.prepare(
      'INSERT OR REPLACE INTO details (url_id, headers, h1_all, h2_all, json_ld) VALUES (?, ?, ?, ?, ?)',
    ),
    edge: db.prepare('INSERT INTO links (from_id, to_id, type, anchor, alt, nofollow) VALUES (?, ?, ?, ?, ?, ?)'),
    queue: db.prepare('SELECT id, url, scope, kind FROM urls WHERE done = 0 AND id > ? ORDER BY id LIMIT ?'),
    crawlRow: db.prepare('SELECT * FROM crawl WHERE id = 1'),
    saveState: db.prepare(
      `UPDATE crawl SET status = ?, finished_at = ?, elapsed_ms = ?, url_count = ?, internal_count = ?,
         external_count = ?, sitemap_urls = ?, limit_reached = ? WHERE id = 1`,
    ),

    sitemapMax: db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM sitemap'),
    sitemapInsert: db.prepare('INSERT OR IGNORE INTO sitemap (url) VALUES (?)'),
    sitemapRowsAfter: db.prepare(
      'SELECT u.id FROM sitemap s JOIN urls u ON u.url = s.url WHERE s.id > ? AND u.in_sitemap = 0',
    ),
    setInSitemap: db.prepare('UPDATE urls SET in_sitemap = 1, v = ? WHERE id = ?'),
    sitemapAfter: db.prepare(
      `SELECT s.id, s.url, EXISTS (SELECT 1 FROM urls u WHERE u.url = s.url) AS has
       FROM sitemap s WHERE s.id > ? ORDER BY s.id LIMIT ?`,
    ),

    runtimeRows: db.prepare('SELECT id, done, depth, inlinks, missing_alt_refs FROM urls'),

    sync: db.prepare(`SELECT ${RECORD_COLUMNS} FROM urls WHERE done = 1 AND v > ? ORDER BY v LIMIT ?`),
    byId: db.prepare(`SELECT ${RECORD_COLUMNS} FROM urls WHERE id = ?`),
    urlOf: db.prepare('SELECT url FROM urls WHERE id = ?'),
    hop: db.prepare('SELECT done, status, redirect_url FROM urls WHERE url = ?'),
    details: db.prepare('SELECT headers, h1_all, h2_all, json_ld FROM details WHERE url_id = ?'),
    inlinks: db.prepare(
      `SELECT l.from_id AS id, u.url, u.scope, l.type, l.anchor, l.alt, l.nofollow, u.done, u.status
       FROM links l JOIN urls u ON u.id = l.from_id WHERE l.to_id = ? ORDER BY l.rowid LIMIT ?`,
    ),
    outlinks: db.prepare(
      `SELECT l.to_id AS id, u.url, u.scope, l.type, l.anchor, l.alt, l.nofollow, u.done, u.status
       FROM links l JOIN urls u ON u.id = l.to_id WHERE l.from_id = ? ORDER BY l.rowid LIMIT ?`,
    ),
    inlinksTotal: db.prepare('SELECT COUNT(*) AS n FROM links WHERE to_id = ?'),
    outlinksTotal: db.prepare('SELECT COUNT(*) AS n FROM links WHERE from_id = ?'),
    exportMax: db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM links'),
    exportPage: db.prepare(
      `SELECT l.rowid AS rid, l.type, f.url AS source, t.url AS target, l.anchor, l.alt, l.nofollow, t.done, t.status
       FROM links l JOIN urls f ON f.id = l.from_id JOIN urls t ON t.id = l.to_id
       WHERE l.rowid > ? AND l.rowid <= ? ORDER BY l.rowid LIMIT ?`,
    ),
  };
}

type Statements = ReturnType<typeof prepareStatements>;

/** Single-value query helper: `SELECT … AS n`. */
const num = (stmt: Statements[keyof Statements], ...params: SQLInputValue[]) =>
  (stmt.get(...params) as { n: number } | undefined)?.n ?? 0;

// ───────────────────────────────── the store ─────────────────────────────────

/**
 * One open crawl file (the server keeps at most two: the open and the active crawl, see index.ts).
 * Finished rows (done = 1) are visible to the
 * client; every change of a finished row gets a unique, increasing version `v`, and sync
 * hands out rows by version. Waiting rows keep v = 0.
 */
export class CrawlStore {
  readonly id: string;
  readonly config: CrawlConfig;
  status: CrawlStatus;
  stats: CrawlStats;
  /** Highest version handed out. */
  version: number;
  /** All rows, waiting or finished (maxUrls counts these). */
  rowCount: number;

  private readonly db: DatabaseSync;
  private readonly q: Statements;
  private inUnit = false;
  private pendingUnits = 0;
  /** RAM changes of the current unit, undone if it rolls back: rows added, counter bumps (+id / -id). */
  private unitRows = 0;
  private unitCounts: number[] = [];

  // Runtime state while a crawler works on this crawl (see attach), indexed by row id.
  private depth = new Int32Array(0); // -1 = null
  private done = new Uint8Array(0);
  private inlinks = new Int32Array(0);
  private missingAlt = new Int32Array(0);
  /** Counters changed since the last flush. */
  private dirty = new Uint8Array(0);
  private dirtyIds: number[] = [];

  private constructor(db: DatabaseSync, row: CrawlRow) {
    this.db = db;
    this.q = prepareStatements(db);
    this.id = row.crawl_id;
    this.config = JSON.parse(row.config) as CrawlConfig;
    this.status = row.status as CrawlStatus;
    this.stats = {
      ...emptyStats(),
      crawled: row.url_count,
      internal: row.internal_count,
      external: row.external_count,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      elapsedMs: row.elapsed_ms,
      sitemapUrls: row.sitemap_urls,
      limitReached: row.limit_reached === 1,
    };
    this.version = num(this.q.maxVersion);
    this.rowCount = num(this.q.count);
  }

  /** Creates the crawl file and its crawl row. */
  static create(id: string, config: CrawlConfig): CrawlStore {
    mkdirSync(CRAWLS_DIR, { recursive: true });
    const db = openDb(crawlFile(id));
    const startUrl = config.mode === 'spider' ? config.startUrl : (config.listUrls[0] ?? '');
    const row: CrawlRow = {
      crawl_id: id,
      mode: config.mode,
      start_url: startUrl,
      host: hostOf(startUrl),
      config: json(config),
      status: 'running',
      started_at: Date.now(),
      finished_at: null,
      elapsed_ms: 0,
      url_count: 0,
      internal_count: 0,
      external_count: 0,
      sitemap_urls: 0,
      limit_reached: 0,
    };
    try {
      db.exec('BEGIN');
      db.exec(SCHEMA);
      db.prepare(
        `INSERT INTO crawl (id, crawl_id, mode, start_url, host, config, status, started_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, row.mode, txt(row.start_url), row.host, row.config, row.status, row.started_at);
      db.exec('COMMIT');
    } catch (err) {
      db.close();
      deleteCrawlFiles(id);
      throw err;
    }
    return new CrawlStore(db, row);
  }

  /** Opens a crawl file. A crawl still marked running belonged to a process that died: paused. */
  static open(id: string): CrawlStore {
    const file = crawlFile(id);
    if (!existsSync(file)) throw Object.assign(new Error(`Crawl ${id} nicht gefunden`), { code: 'ENOENT' });
    const db = openDb(file);
    let store: CrawlStore;
    try {
      const row = db.prepare('SELECT * FROM crawl WHERE id = 1').get() as CrawlRow | undefined;
      if (!row) throw new Error(`Crawl-Datei ${id} ist leer`);
      store = new CrawlStore(db, row);
      if (store.status === 'running') {
        store.status = 'paused';
        store.flush();
      }
    } catch (err) {
      db.close();
      throw err;
    }
    store.stats.queued = store.status === 'paused' ? num(store.q.countWaiting) : 0;
    return store;
  }

  get isOpen(): boolean {
    return this.db.isOpen;
  }

  get startUrl(): string {
    return this.config.mode === 'spider' ? this.config.startUrl : (this.config.listUrls[0] ?? '');
  }

  get host(): string {
    return hostOf(this.startUrl);
  }

  /** Closes the file; whatever was not flushed is discarded (crawlers flush before). */
  close(): void {
    if (!this.db.isOpen) return;
    try {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    } finally {
      this.db.close();
    }
  }

  /**
   * Runs `fn` as one atomic unit (a savepoint; nested calls join it). Units are grouped into one
   * write transaction, and only flush() commits it (≈ every 1.5 s, on every status change and
   * after COMMIT_EVERY units): one commit per URL would cost more than all its other writes.
   * So every commit carries matching rows, edges, counters and stats; a crash loses at most the
   * uncommitted units, never part of one, and the file stays consistent.
   */
  tx<T>(fn: () => T): T {
    if (this.inUnit) return fn();
    if (!this.db.isTransaction) this.db.exec('BEGIN');
    this.db.exec('SAVEPOINT unit');
    this.inUnit = true;
    this.unitRows = 0;
    this.unitCounts = [];
    let result: T;
    try {
      result = fn();
    } catch (err) {
      this.inUnit = false;
      if (this.db.isTransaction) this.db.exec('ROLLBACK TO unit; RELEASE unit');
      // undo what the unit did in RAM, too (a broken database pauses the crawl anyway)
      this.rowCount -= this.unitRows;
      for (const c of this.unitCounts) {
        if (c > 0) this.inlinks[c]--;
        else this.missingAlt[-c]--;
      }
      throw err;
    }
    this.inUnit = false;
    this.db.exec('RELEASE unit');
    if (++this.pendingUnits >= COMMIT_EVERY) this.flush();
    return result;
  }

  // ───────────────────────────── crawl runtime ─────────────────────────────

  /**
   * Builds the runtime state from the last commit: typed arrays from the urls table, stats from
   * the crawl row (flush writes both in every commit). Uncommitted work is discarded.
   */
  attach(): void {
    if (this.db.isTransaction) this.db.exec('ROLLBACK');
    this.pendingUnits = 0;
    const c = this.q.crawlRow.get() as unknown as CrawlRow;
    Object.assign(this.stats, {
      crawled: c.url_count,
      internal: c.internal_count,
      external: c.external_count,
      elapsedMs: c.elapsed_ms,
      sitemapUrls: c.sitemap_urls,
      limitReached: c.limit_reached === 1,
    });
    this.rowCount = num(this.q.count);
    this.version = num(this.q.maxVersion);
    const size = Math.max(this.config.maxUrls, this.rowCount) + 1;
    this.depth = new Int32Array(size).fill(-1);
    this.done = new Uint8Array(size);
    this.inlinks = new Int32Array(size);
    this.missingAlt = new Int32Array(size);
    this.dirty = new Uint8Array(size);
    this.dirtyIds = [];
    type RuntimeRow = { id: number; done: number; depth: number | null; inlinks: number; missing_alt_refs: number };
    for (const r of this.q.runtimeRows.iterate() as Iterable<RuntimeRow>) {
      this.ensure(r.id);
      this.depth[r.id] = r.depth ?? -1;
      this.done[r.id] = r.done;
      this.inlinks[r.id] = r.inlinks;
      this.missingAlt[r.id] = r.missing_alt_refs;
    }
  }

  private ensure(id: number): void {
    if (id < this.depth.length) return;
    const size = Math.max(id + 1, this.depth.length * 2);
    const grow = <T extends Int32Array | Uint8Array>(a: T, b: T): T => (b.set(a), b);
    this.depth = grow(this.depth, new Int32Array(size).fill(-1));
    this.done = grow(this.done, new Uint8Array(size));
    this.inlinks = grow(this.inlinks, new Int32Array(size));
    this.missingAlt = grow(this.missingAlt, new Int32Array(size));
    this.dirty = grow(this.dirty, new Uint8Array(size));
  }

  /** Version for a change of row `id`: a new one if the client already sees the row, else 0. */
  private touch(id: number): number {
    return this.done[id] ? ++this.version : 0;
  }

  private markDirty(id: number): void {
    if (this.dirty[id]) return;
    this.dirty[id] = 1;
    this.dirtyIds.push(id);
  }

  lookup(url: string): number | undefined {
    return (this.q.lookup.get(txt(url)) as { id: number } | undefined)?.id;
  }

  /** New waiting row; in_sitemap comes from the sitemap table. */
  addRow(url: string, scope: Scope, kind: Kind, depth: number | null): number {
    const id = Number(this.q.insert.run(txt(url), scope, kind, depth).lastInsertRowid);
    this.rowCount++;
    this.unitRows++;
    this.ensure(id);
    this.depth[id] = depth ?? -1;
    this.done[id] = 0;
    this.inlinks[id] = 0;
    this.missingAlt[id] = 0;
    this.dirty[id] = 0;
    return id;
  }

  isDone(id: number): boolean {
    return this.done[id] === 1;
  }

  depthOf(id: number): number | null {
    const d = this.depth[id];
    return d < 0 ? null : d;
  }

  /** Lowers the depth of a row (rare, written right away; no propagation to its targets). */
  lowerDepth(id: number, depth: number): void {
    const current = this.depth[id];
    if (current >= 0 && current <= depth) return;
    this.depth[id] = depth;
    this.q.setDepth.run(depth, this.touch(id), id);
  }

  addEdge(from: number, to: number, type: LinkType, anchor: string, alt: string | null, nofollow: boolean): void {
    this.q.edge.run(from, to, type, txt(anchor), txtOrNull(alt), nofollow ? 1 : 0);
  }

  countInlink(id: number): void {
    this.inlinks[id]++;
    if (this.inUnit) this.unitCounts.push(id);
    this.markDirty(id);
  }

  countMissingAlt(id: number): void {
    this.missingAlt[id]++;
    if (this.inUnit) this.unitCounts.push(-id);
    this.markDirty(id);
  }

  /** Writes a fetched (or blocked) URL: from now on it is visible to the client. */
  finishRow(row: UrlRecord, detail: Detail | null): void {
    const { id } = row;
    this.q.finish.run({
      id,
      v: ++this.version,
      kind: row.kind,
      status: row.status,
      statusText: txt(row.statusText),
      blocked: row.blocked ? 1 : 0,
      contentType: txt(row.contentType),
      redirectUrl: txtOrNull(row.redirectUrl),
      size: row.size,
      responseTime: row.responseTime,
      indexable: row.indexable ? 1 : 0,
      reason: row.indexabilityReason,
      title: txtOrNull(row.title),
      titleCount: row.titleCount,
      metaDescription: txtOrNull(row.metaDescription),
      metaDescriptionCount: row.metaDescriptionCount,
      h1: json(row.h1),
      h1Count: row.h1Count,
      h2: json(row.h2),
      h2Count: row.h2Count,
      metaRobots: txtOrNull(row.metaRobots),
      xRobotsTag: txtOrNull(row.xRobotsTag),
      canonical: txtOrNull(row.canonical),
      canonicalCount: row.canonicalCount,
      hreflang: json(row.hreflang),
      lang: txtOrNull(row.lang),
      wordCount: row.wordCount,
      hash: row.hash,
      structuredTypes: json(row.structuredTypes),
      structuredErrors: row.structuredErrors,
      mixedContent: row.mixedContent ? 1 : 0,
      hsts: row.hsts ? 1 : 0,
      inlinks: this.inlinks[id],
      outlinks: row.outlinks,
      externalOutlinks: row.externalOutlinks,
      missingAltRefs: this.missingAlt[id],
    });
    if (detail) {
      this.q.detail.run(id, json(detail.headers), json(detail.h1All), json(detail.h2All), json(detail.jsonLd));
    }
    this.done[id] = 1;
    this.dirty[id] = 0; // counters went out with the row
    this.stats.crawled++;
    if (row.scope === 'internal') this.stats.internal++;
    else this.stats.external++;
  }

  /** Next waiting rows after `cursor` (row id), in discovery order. */
  queueAfter(cursor: number, limit: number): QueueItem[] {
    return this.q.queue.all(cursor, limit) as unknown as QueueItem[];
  }

  countWaiting(): number {
    return num(this.q.countWaiting);
  }

  /** Writes changed counters (finished rows get a new version) and the crawl row, then commits. */
  flush(): void {
    if (!this.db.isTransaction) this.db.exec('BEGIN');
    for (const id of this.dirtyIds) {
      if (!this.dirty[id]) continue;
      this.dirty[id] = 0;
      this.q.setCounters.run(this.inlinks[id], this.missingAlt[id], this.touch(id), id);
    }
    this.dirtyIds = [];
    const s = this.stats;
    this.q.saveState.run(
      this.status,
      s.finishedAt,
      Math.round(s.elapsedMs),
      s.crawled,
      s.internal,
      s.external,
      s.sitemapUrls,
      s.limitReached ? 1 : 0,
    );
    this.db.exec('COMMIT');
    this.pendingUnits = 0;
  }

  /** Ends a paused crawl that has no crawler (e.g. after a restart). */
  markStopped(): void {
    this.status = 'stopped';
    this.stats.finishedAt = Date.now();
    this.stats.queued = 0;
    this.stats.urlsPerSecond = 0;
    this.flush();
  }

  // ───────────────────────────── sitemaps ─────────────────────────────

  /** Remembers sitemap URLs (up to `max` in total) and marks rows that already exist. */
  addSitemapUrls(urls: string[], max: number): void {
    this.tx(() => {
      const before = num(this.q.sitemapMax);
      for (const url of urls) {
        if (this.stats.sitemapUrls >= max) break;
        if (this.q.sitemapInsert.run(txt(url)).changes) this.stats.sitemapUrls++;
      }
      const rows = this.q.sitemapRowsAfter.all(before) as { id: number }[];
      for (const { id } of rows) this.q.setInSitemap.run(this.touch(id), id);
    });
  }

  /** Sitemap URLs after `cursor` (sitemap id); `has` = a row exists already. */
  sitemapAfter(cursor: number, limit: number): { id: number; url: string; has: number }[] {
    return this.q.sitemapAfter.all(cursor, limit) as { id: number; url: string; has: number }[];
  }

  // ───────────────────────────── reading ─────────────────────────────

  sync(since: number): { rows: UrlRecord[]; more: boolean; version: number } {
    const raw = this.q.sync.all(since, SYNC_PAGE_SIZE + 1) as unknown as UrlRow[];
    const more = raw.length > SYNC_PAGE_SIZE;
    if (more) raw.length = SYNC_PAGE_SIZE;
    const rows = raw.map(toRecord);
    return { rows, more, version: rows.length ? rows[rows.length - 1].v : since };
  }

  /** Address of a row (waiting or finished); null if there is no such row. */
  urlOf(id: number): string | null {
    return (this.q.urlOf.get(id) as { url: string } | undefined)?.url ?? null;
  }

  /** null if there is no such row. Waiting rows come with v = 0. */
  detail(id: number): UrlDetail | null {
    const row = this.q.byId.get(id) as UrlRow | undefined;
    if (!row) return null;
    const d = this.q.details.get(id) as { headers: string; h1_all: string; h2_all: string; json_ld: string } | undefined;
    return {
      record: toRecord(row),
      headers: d ? (JSON.parse(d.headers) as Record<string, string>) : {},
      h1All: d ? list(d.h1_all) : [],
      h2All: d ? list(d.h2_all) : [],
      jsonLd: d ? list(d.json_ld) : [],
      redirectChain: this.redirectChain(row),
      inlinks: (this.q.inlinks.all(id, DETAIL_LINK_LIMIT) as unknown as LinkDbRow[]).map(toLinkRow),
      outlinks: (this.q.outlinks.all(id, DETAIL_LINK_LIMIT) as unknown as LinkDbRow[]).map(toLinkRow),
      inlinksTotal: num(this.q.inlinksTotal, id),
      outlinksTotal: num(this.q.outlinksTotal, id),
    };
  }

  private redirectChain(start: UrlRow): RedirectHop[] {
    if (!start.redirect_url) return [];
    const hops: RedirectHop[] = [{ url: start.url, status: start.status }];
    const seen = new Set([start.url]);
    let target: string | null = start.redirect_url;
    for (let i = 0; i < 10 && target; i++) {
      const url: string = target;
      const next = this.q.hop.get(url) as { done: number; status: number; redirect_url: string | null } | undefined;
      const done = next?.done === 1;
      hops.push({ url, status: done ? next.status : null });
      if (seen.has(url) || !done) break; // loop, or end of what we know
      seen.add(url);
      target = next.redirect_url;
    }
    return hops;
  }

  /**
   * CSV of all link edges that exist when the export starts, read in portions by rowid;
   * between portions the event loop gets a turn, so a running crawl keeps going.
   */
  linksCsv(sepParam: string): ReadableStream<Uint8Array> {
    const sep = sepParam === ',' ? ',' : sepParam === '\t' || sepParam === 'tab' ? '\t' : ';';
    const cell = (v: string) => (v.includes(sep) || /["\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    const line = (cells: string[]) => `${cells.map(cell).join(sep)}\r\n`;
    const encoder = new TextEncoder();
    const last = num(this.q.exportMax);
    let after = 0;
    type ExportRow = {
      rid: number;
      type: string;
      source: string;
      target: string;
      anchor: string;
      alt: string | null;
      nofollow: number;
      done: number;
      status: number;
    };

    return new ReadableStream<Uint8Array>({
      start: (ctrl) => {
        ctrl.enqueue(
          encoder.encode(`﻿${line(['Typ', 'Quelle', 'Ziel', 'Ankertext', 'Alt-Text', 'Nofollow', 'Status Ziel'])}`),
        );
      },
      pull: async (ctrl) => {
        await yieldToLoop();
        if (after >= last || !this.db.isOpen) {
          ctrl.close();
          return;
        }
        let rows: ExportRow[];
        try {
          rows = this.q.exportPage.all(after, last, EXPORT_BATCH) as unknown as ExportRow[];
        } catch (err) {
          ctrl.error(err);
          return;
        }
        if (!rows.length) {
          ctrl.close();
          return;
        }
        let chunk = '';
        for (const r of rows) {
          chunk += line([
            r.type,
            r.source,
            r.target,
            r.anchor,
            r.alt ?? '',
            r.nofollow ? 'ja' : 'nein',
            r.done ? String(r.status) : '',
          ]);
        }
        after = rows[rows.length - 1].rid;
        ctrl.enqueue(encoder.encode(chunk));
      },
    });
  }

  /** `stats`: the live numbers (from the crawler, if this is the active crawl). */
  toSavedCrawl(stats: CrawlStats, open: boolean): SavedCrawl {
    const live = this.status === 'running' || this.status === 'paused';
    return {
      id: this.id,
      mode: this.config.mode,
      startUrl: this.startUrl,
      host: this.host,
      startedAt: stats.startedAt ?? 0,
      finishedAt: live ? Date.now() : (stats.finishedAt ?? Date.now()),
      urlCount: stats.crawled,
      status: this.status,
      internalCount: stats.internal,
      externalCount: stats.external,
      queued: live ? stats.queued : 0,
      elapsedMs: Math.round(stats.elapsedMs),
      maxUrls: this.config.maxUrls,
      limitReached: stats.limitReached,
      sizeBytes: fileSize(this.id),
      open,
    };
  }
}

// ───────────────────────────── crawl files ─────────────────────────────

function crawlIds(): string[] {
  let files: string[];
  try {
    files = readdirSync(CRAWLS_DIR);
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith('.db'))
    .map((f) => f.slice(0, -3))
    .filter(isValidCrawlId);
}

/**
 * Reads the crawl row of a file that is not in memory; null if unreadable.
 * `withQueue`: also count the waiting rows of a running or paused crawl.
 */
function readCrawlRow(id: string, withQueue = false): (CrawlRow & { queued: number }) | null {
  const file = crawlFile(id);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { timeout: 2000 });
    const row = db.prepare('SELECT * FROM crawl WHERE id = 1').get() as CrawlRow | undefined;
    if (!row) return null;
    const live = row.status === 'running' || row.status === 'paused';
    const queued = withQueue && live ? (db.prepare('SELECT COUNT(*) AS n FROM urls WHERE done = 0').get() as { n: number }).n : 0;
    return { ...row, queued };
  } catch {
    return null; // half-written or foreign file
  } finally {
    db?.close();
  }
}

/** A crawl that is not in memory, read from its file; null if there is none or it is unreadable. */
export function readSavedCrawl(id: string): SavedCrawl | null {
  const c = readCrawlRow(id, true);
  if (!c) return null;
  let maxUrls = 0;
  try {
    maxUrls = Number((JSON.parse(c.config) as Partial<CrawlConfig>).maxUrls) || 0;
  } catch {
    // foreign or broken config
  }
  const live = c.status === 'running' || c.status === 'paused';
  return {
    id,
    mode: c.mode as CrawlMode,
    startUrl: c.start_url,
    host: c.host,
    startedAt: c.started_at,
    finishedAt: live ? Date.now() : (c.finished_at ?? Date.now()),
    urlCount: c.url_count,
    status: c.status as CrawlStatus,
    internalCount: c.internal_count,
    externalCount: c.external_count,
    queued: c.queued,
    elapsedMs: c.elapsed_ms,
    maxUrls,
    limitReached: c.limit_reached === 1,
    sizeBytes: fileSize(id),
    open: false,
  };
}

/**
 * All crawls with at least one finished URL, newest first. `inMemory` (the open and the active
 * crawl, with live numbers) replace what their files say; the open and the running crawl are
 * listed even without a finished URL.
 */
export function listSavedCrawls(inMemory: SavedCrawl[]): SavedCrawl[] {
  const memory = new Map(inMemory.map((c) => [c.id, c]));
  const crawls: SavedCrawl[] = [];
  for (const id of crawlIds()) {
    const m = memory.get(id);
    if (m) {
      if (m.urlCount > 0 || m.open || m.status === 'running') crawls.push(m);
      continue;
    }
    const c = readSavedCrawl(id);
    if (c && c.urlCount > 0) crawls.push(c);
  }
  return crawls.sort((a, b) => b.startedAt - a.startedAt);
}

export function crawlExists(id: string): boolean {
  return existsSync(crawlFile(id));
}

/** Deletes the crawl file with its -wal/-shm; false if there was no crawl file. */
export function deleteCrawlFiles(id: string): boolean {
  const file = crawlFile(id);
  const found = existsSync(file);
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      unlinkSync(f);
    } catch {
      // already gone
    }
  }
  return found;
}

/** Server start: crawls still marked running belonged to a dead process → repair and pause them. */
export function recoverCrawls(): void {
  mkdirSync(CRAWLS_DIR, { recursive: true });
  for (const id of crawlIds()) {
    if (readCrawlRow(id)?.status !== 'running') continue;
    try {
      CrawlStore.open(id).close();
      console.log(`Crawl ${id} war unterbrochen und ist jetzt pausiert.`);
    } catch (err) {
      console.error(`Crawl ${id} konnte nicht wiederhergestellt werden:`, err);
    }
  }
}
