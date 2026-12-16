/**
 * Die Daten-Werkzeuge des Agents als reine Funktionen: nur node:sqlite und node:fs, keine
 * Abhängigkeit vom restlichen Server. Sie laufen im Pi-Prozess (geladen von pi-extension.ts)
 * direkt auf der Crawl-Datei, nur lesend – parallel zum Crawler (WAL erlaubt parallele Leser).
 *
 * Jede Lese-Verbindung bekommt:
 * - die temporären Sichten `crawled_urls` (= urls mit done = 1, plus berechnete Spalte `path`)
 *   und `pages` (= interne HTML-Seiten mit Status 200),
 * - `REGEXP` (JavaScript-Regex) und ein Unicode-fähiges `lower()`/`upper()`,
 * - einen Authorizer, der nur Lesen erlaubt (zusätzlich zum read-only Öffnen).
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { ISSUE_AREAS, issueWhere, SEVERITY_ORDER } from './issues.ts';
import type { IssueSeverity } from './issues.ts';

export type ToolName = 'query' | 'issues' | 'crawl_overview' | 'url_report' | 'list_crawls';

export interface ToolEnv {
  /** Datenordner des Servers (enthält crawls/<id>.db). */
  dataDir: string;
  /** Liefert die ID des in der App geöffneten Crawls (null = keiner). */
  currentCrawl: () => Promise<string | null>;
}

export interface ToolResult {
  ok: boolean;
  /** Text für das Modell (kompaktes JSON oder Fehlermeldung). */
  text: string;
  /** Einzeiler für die Anzeige, z. B. „23 Zeilen“. */
  summary: string;
  /** Lesbare Vorschau für die Anzeige. */
  preview: string;
}

export const MAX_ROWS = 200;
const MAX_CELL = 300;
const MAX_SQL = 20_000;
const LINK_TOP = 20;

const fail = (text: string, summary = text): ToolResult => ({ ok: false, text, summary: oneLine(summary), preview: text });
const oneLine = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;
const fmtDate = (ts: number | null) => (ts ? new Date(ts).toLocaleString('de-DE') : null);
const isValidCrawlId = (id: string) => /^[\w-]{1,80}$/.test(id);
const crawlFile = (dataDir: string, id: string) => path.join(dataDir, 'crawls', `${id}.db`);

// ───────────────────────────── Verbindung ─────────────────────────────

/** Pfad (ohne Query) einer normalisierten http(s)-URL – wie pathOf() in der Oberfläche. */
const PQ = `substr(url, instr(substr(url, 9), '/') + 8)`;
const PATH = `CASE WHEN instr(${PQ}, '?') > 0 THEN substr(${PQ}, 1, instr(${PQ}, '?') - 1) ELSE ${PQ} END`;

const VIEWS = `
  CREATE TEMP VIEW crawled_urls AS SELECT *, ${PATH} AS path FROM main.urls WHERE done = 1;
  CREATE TEMP VIEW pages AS SELECT * FROM crawled_urls WHERE scope = 'internal' AND kind = 'html' AND status = 200;
`;

const READ_PRAGMAS = new Set(['table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'table_list', 'foreign_key_list']);
const ALLOWED_ACTIONS = new Set([constants.SQLITE_SELECT, constants.SQLITE_READ, constants.SQLITE_FUNCTION, constants.SQLITE_RECURSIVE]);

const regexCache = new Map<string, RegExp>();
function regexp(pattern: unknown, value: unknown): number | null {
  if (value === null || value === undefined || pattern === null || pattern === undefined) return null;
  const p = String(pattern);
  let re = regexCache.get(p);
  if (!re) {
    try {
      re = new RegExp(p);
    } catch (err) {
      throw new Error(`Ungültiger regulärer Ausdruck ${JSON.stringify(p)}: ${(err as Error).message}`);
    }
    if (regexCache.size > 100) regexCache.clear();
    regexCache.set(p, re);
  }
  return re.test(String(value)) ? 1 : 0;
}

/** Öffnet eine Crawl-Datei nur lesend, mit Sichten, Hilfsfunktionen und Lese-Authorizer. */
export function openCrawlDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    db.function('regexp', { deterministic: true }, regexp);
    db.function('lower', { deterministic: true }, (s: unknown) => (typeof s === 'string' ? s.toLowerCase() : s === null ? null : String(s).toLowerCase()));
    db.function('upper', { deterministic: true }, (s: unknown) => (typeof s === 'string' ? s.toUpperCase() : s === null ? null : String(s).toUpperCase()));
    db.exec(VIEWS);
    // PRAGMA-Anweisungen lässt checkSql nie durch; hier kommen nur Tabellenfunktionen wie
    // pragma_table_info('urls') an (die gibt es nur für Pragmas ohne Seiteneffekt) – trotzdem nur eine Auswahl.
    db.setAuthorizer((action, arg1) => {
      if (ALLOWED_ACTIONS.has(action)) return constants.SQLITE_OK;
      if (action === constants.SQLITE_PRAGMA && READ_PRAGMAS.has(String(arg1).toLowerCase())) return constants.SQLITE_OK;
      return constants.SQLITE_DENY;
    });
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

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

const crawlRow = (db: DatabaseSync) => db.prepare('SELECT * FROM crawl WHERE id = 1').get() as unknown as CrawlRow | undefined;
const count = (db: DatabaseSync, sql: string, ...params: (string | number)[]) =>
  Number((db.prepare(sql).get(...params) as { n: number } | undefined)?.n ?? 0);

/** Welcher Crawl? Angegeben oder der in der App geöffnete. */
async function resolveCrawl(env: ToolEnv, crawl: unknown): Promise<{ id: string; file: string } | ToolResult> {
  let id: string | null;
  if (typeof crawl === 'string' && crawl.trim()) {
    id = crawl.trim();
    if (!isValidCrawlId(id)) return fail(`Ungültige Crawl-ID „${id}“. list_crawls zeigt die gespeicherten Crawls.`);
  } else {
    try {
      id = await env.currentCrawl();
    } catch (err) {
      return fail(`Der Screaming-Dog-Server ist nicht erreichbar (${(err as Error).message}).`);
    }
    if (!id) {
      return fail(
        'In der App ist gerade kein Crawl geöffnet. Bitte den Nutzer, einen Crawl zu starten oder zu öffnen – oder nimm mit list_crawls einen gespeicherten Crawl und gib dessen ID als `crawl` an.',
        'Kein Crawl geöffnet',
      );
    }
  }
  const file = crawlFile(env.dataDir, id);
  if (!existsSync(file)) return fail(`Crawl „${id}“ nicht gefunden. list_crawls zeigt die gespeicherten Crawls.`, 'Crawl nicht gefunden');
  return { id, file };
}

async function withCrawl(env: ToolEnv, crawl: unknown, fn: (db: DatabaseSync, id: string) => ToolResult): Promise<ToolResult> {
  const target = await resolveCrawl(env, crawl);
  if ('ok' in target) return target;
  let db: DatabaseSync;
  try {
    db = openCrawlDb(target.file);
  } catch (err) {
    return fail(`Crawl „${target.id}“ lässt sich nicht öffnen: ${(err as Error).message}`, 'Crawl nicht lesbar');
  }
  try {
    return fn(db, target.id);
  } catch (err) {
    return fail(`Fehler beim Lesen des Crawls: ${(err as Error).message}`);
  } finally {
    db.close();
  }
}

// ───────────────────────────── query ─────────────────────────────

/**
 * Prüft, dass `sql` genau eine Anweisung ist und mit SELECT oder WITH beginnt.
 * Liefert eine Fehlermeldung oder null. (node:sqlite übersetzt bei mehreren Anweisungen
 * stillschweigend nur die erste – deshalb hier selbst prüfen.)
 */
export function checkSql(sql: string): string | null {
  if (!sql.trim()) return 'Leere Abfrage.';
  if (sql.length > MAX_SQL) return `Abfrage zu lang (über ${MAX_SQL} Zeichen).`;
  let first = '';
  let i = 0;
  const n = sql.length;
  let statementEnded = false;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (statementEnded) return 'Nur eine Anweisung pro Abfrage erlaubt (nach dem Semikolon folgt noch etwas).';
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < n) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      i = j + 1;
      continue;
    }
    if (c === ';') {
      statementEnded = true;
      i++;
      continue;
    }
    if (!first && /[A-Za-z]/.test(c)) {
      const m = /^[A-Za-z]+/.exec(sql.slice(i));
      first = m ? m[0].toUpperCase() : '';
      if (first !== 'SELECT' && first !== 'WITH') {
        return `Nur lesende Abfragen sind erlaubt: Die Anweisung muss mit SELECT oder WITH beginnen (gefunden: ${first}).`;
      }
      i += first.length;
      continue;
    }
    if (!first) return 'Die Abfrage muss mit SELECT oder WITH beginnen.';
    i++;
  }
  return first ? null : 'Leere Abfrage.';
}

function cell(v: unknown): unknown {
  if (typeof v === 'string') return v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Uint8Array) return `[BLOB, ${v.byteLength} Bytes]`;
  return v;
}

function sqlError(err: unknown): ToolResult {
  const msg = (err as Error).message ?? String(err);
  if (/not authorized|readonly|read-only/i.test(msg)) {
    return fail(
      `Nicht erlaubt: Erlaubt sind nur lesende Abfragen (SELECT/WITH) auf die Crawl-Daten – kein Schreiben, ATTACH, PRAGMA mit Wirkung oder Transaktionen. (SQLite: ${msg})`,
      'Nicht erlaubt (nur lesende Abfragen)',
    );
  }
  return fail(
    `SQL-Fehler: ${msg}\nSichten: crawled_urls, pages (Spalten wie urls plus path). Tabellen: links, details, sitemap, crawl. Korrigiere die Abfrage und versuche es erneut.`,
    `SQL-Fehler: ${msg}`,
  );
}

function previewTable(columns: string[], rows: unknown[][]): string {
  const fmt = (v: unknown) => (v === null ? '∅' : typeof v === 'string' ? v.replace(/\s+/g, ' ') : String(v));
  const lines = [columns.join(' | ')];
  for (const r of rows) lines.push(r.map(fmt).join(' | '));
  return lines.join('\n');
}

export function runQuery(db: DatabaseSync, sql: string): ToolResult {
  const problem = checkSql(sql);
  if (problem) return fail(problem);
  let stmt;
  try {
    stmt = db.prepare(sql);
  } catch (err) {
    return sqlError(err);
  }
  stmt.setReturnArrays(true);
  const columns = stmt.columns().map((c) => c.name);
  const rows: unknown[][] = [];
  let truncated = false;
  const started = Date.now();
  try {
    for (const row of stmt.iterate() as Iterable<unknown[]>) {
      if (rows.length === MAX_ROWS) {
        truncated = true;
        break;
      }
      rows.push(row.map(cell));
    }
  } catch (err) {
    return sqlError(err);
  }
  const ms = Date.now() - started;
  const result: Record<string, unknown> = { columns, rows, rowCount: rows.length, truncated };
  if (truncated) result.note = `Nur die ersten ${MAX_ROWS} Zeilen. Für Anzahlen COUNT(*) verwenden, sonst eingrenzen (WHERE/LIMIT).`;
  const summary = `${truncated ? 'über ' : ''}${plural(rows.length, 'Zeile', 'Zeilen')}${truncated ? ' (gekürzt)' : ''} · ${ms} ms`;
  return { ok: true, text: JSON.stringify(result), summary, preview: previewTable(columns, rows) };
}

// ───────────────────────────── issues ─────────────────────────────

export interface IssueHit {
  id: string;
  area: string;
  label: string;
  severity: IssueSeverity;
  count: number;
  base: number;
  from: 'pages' | 'crawled_urls';
  where: string;
}

/** Alle Issues mit Treffern, sortiert nach Schweregrad, dann Anzahl – wie die Issue-Liste der Oberfläche. */
export function computeIssues(db: DatabaseSync): IssueHit[] {
  const hasSitemap = (crawlRow(db)?.sitemap_urls ?? 0) > 0;
  const hits: IssueHit[] = [];
  for (const area of ISSUE_AREAS) {
    if (area.needsSitemap && !hasSitemap) continue;
    const sums = area.filters.map((f, i) => `SUM(CASE WHEN ${f.cond} THEN 1 ELSE 0 END) AS f${i}`).join(', ');
    const sql = `SELECT COUNT(*) AS base, ${sums} FROM ${area.from}${area.base ? ` WHERE ${area.base}` : ''}`;
    const row = db.prepare(sql).get() as Record<string, number | null>;
    const base = Number(row.base ?? 0);
    area.filters.forEach((f, i) => {
      const n = Number(row[`f${i}`] ?? 0);
      if (n > 0) {
        hits.push({
          id: `${area.id}/${f.id}`,
          area: area.id,
          label: f.label,
          severity: f.severity,
          count: n,
          base,
          from: area.from,
          where: issueWhere(area, f),
        });
      }
    });
  }
  hits.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count);
  return hits;
}

const SEVERITY_DE: Record<IssueSeverity, string> = { error: 'Fehler', warning: 'Warnung', notice: 'Hinweis' };

function runIssues(db: DatabaseSync, crawlId: string): ToolResult {
  const issues = computeIssues(db);
  const text = JSON.stringify({
    crawl: crawlId,
    hint: 'Betroffene URLs: SELECT id, url … FROM <from> WHERE <where>. App-Link: sd:view/<id>.',
    issues,
  });
  const preview = issues.length
    ? issues.map((i) => `${SEVERITY_DE[i.severity]} · ${i.label} · ${i.count} von ${i.base} · ${i.id}`).join('\n')
    : 'Keine Issues gefunden.';
  const errors = issues.filter((i) => i.severity === 'error').length;
  const summary = issues.length ? `${plural(issues.length, 'Issue', 'Issues')}${errors ? `, davon ${errors} Fehler` : ''}` : 'Keine Issues';
  return { ok: true, text, summary, preview };
}

// ───────────────────────────── crawl_overview ─────────────────────────────

/** Status-Wörter in allen Werkzeug-Ergebnissen (auch MCP). */
export const STATUS_DE: Record<string, string> = {
  running: 'läuft',
  paused: 'pausiert',
  finished: 'abgeschlossen',
  stopped: 'gestoppt',
};

function runOverview(db: DatabaseSync, crawlId: string): ToolResult {
  const c = crawlRow(db);
  if (!c) return fail('Die Crawl-Datei enthält keine Stammdaten.');
  let maxUrls: number | null = null;
  try {
    maxUrls = (JSON.parse(c.config) as { maxUrls?: number }).maxUrls ?? null;
  } catch {
    // alte oder fremde Konfiguration
  }
  const all = <T>(sql: string) => db.prepare(sql).all() as unknown as T[];

  const crawled = count(db, 'SELECT COUNT(*) AS n FROM crawled_urls');
  const overview = {
    crawl: {
      id: crawlId,
      start_url: c.start_url,
      host: c.host,
      mode: c.mode,
      status: STATUS_DE[c.status] ?? c.status,
      started: fmtDate(c.started_at),
      finished: fmtDate(c.finished_at),
      duration_s: Math.round(c.elapsed_ms / 1000),
      crawled_urls: crawled,
      internal: count(db, `SELECT COUNT(*) AS n FROM crawled_urls WHERE scope = 'internal'`),
      external: count(db, `SELECT COUNT(*) AS n FROM crawled_urls WHERE scope = 'external'`),
      waiting: count(db, 'SELECT COUNT(*) AS n FROM urls WHERE done = 0'),
      max_urls: maxUrls,
      limit_reached: c.limit_reached === 1,
    },
    pages: {
      internal_html: count(db, `SELECT COUNT(*) AS n FROM crawled_urls WHERE scope = 'internal' AND kind = 'html'`),
      pages_200: count(db, 'SELECT COUNT(*) AS n FROM pages'),
      indexable: count(db, 'SELECT COUNT(*) AS n FROM pages WHERE indexable = 1'),
    },
    status_classes: all<{ class: string; internal: number; external: number }>(
      `SELECT CASE WHEN blocked = 1 THEN 'blockiert (robots.txt)' WHEN status = 0 THEN 'keine Antwort'
              ELSE (status / 100) || 'xx' END AS class,
              SUM(scope = 'internal') AS internal, SUM(scope = 'external') AS external
       FROM crawled_urls GROUP BY class ORDER BY class`,
    ),
    kinds: all(
      `SELECT kind, SUM(scope = 'internal') AS internal, SUM(scope = 'external') AS external
       FROM crawled_urls GROUP BY kind ORDER BY COUNT(*) DESC`,
    ),
    click_depth_internal_html: all(
      `SELECT coalesce(CAST(depth AS TEXT), 'nur Sitemap') AS depth, COUNT(*) AS urls
       FROM crawled_urls WHERE scope = 'internal' AND kind = 'html'
       GROUP BY depth ORDER BY depth IS NULL, depth`,
    ),
    indexability_internal_html: all(
      `SELECT indexability_reason AS reason, COUNT(*) AS urls
       FROM crawled_urls WHERE scope = 'internal' AND kind = 'html'
       GROUP BY reason ORDER BY urls DESC`,
    ),
    response_time_internal: all<{ class: string; urls: number; min_ms: number }>(
      `SELECT CASE WHEN response_time < 500 THEN '< 0,5 s' WHEN response_time < 1000 THEN '0,5–1 s'
                   WHEN response_time < 2000 THEN '1–2 s' WHEN response_time < 5000 THEN '2–5 s' ELSE '≥ 5 s' END AS class,
              COUNT(*) AS urls, MIN(response_time) AS min_ms
       FROM crawled_urls WHERE scope = 'internal' AND status > 0
       GROUP BY class ORDER BY min_ms`,
    ).map((r) => ({ class: r.class, urls: r.urls })),
    response_time_pages_ms: db
      .prepare(`SELECT CAST(AVG(response_time) AS INTEGER) AS avg, MAX(response_time) AS max FROM pages`)
      .get(),
    top_directories_pages: all(
      `SELECT CASE WHEN instr(substr(path, 2), '/') > 0 THEN substr(path, 1, instr(substr(path, 2), '/') + 1) ELSE '/' END AS directory,
              COUNT(*) AS pages
       FROM pages GROUP BY directory ORDER BY pages DESC, directory LIMIT 10`,
    ),
    sitemap: {
      urls_in_sitemaps: c.sitemap_urls,
      crawled_internal_html_in_sitemap: count(
        db,
        `SELECT COUNT(*) AS n FROM crawled_urls WHERE scope = 'internal' AND kind = 'html' AND in_sitemap = 1`,
      ),
    },
  };
  const o = overview.crawl;
  const preview = [
    `${o.start_url} · ${o.status} · ${o.crawled_urls} URLs (intern ${o.internal}, extern ${o.external})`,
    `Seiten (200): ${overview.pages.pages_200}, davon indexierbar ${overview.pages.indexable}`,
    `Statusklassen: ${overview.status_classes.map((s) => `${s.class} ${s.internal + s.external}`).join(', ')}`,
    `Sitemap: ${c.sitemap_urls ? `${c.sitemap_urls} URLs` : 'keine gefunden'}${o.limit_reached ? ' · URL-Limit erreicht' : ''}`,
  ].join('\n');
  return {
    ok: true,
    text: JSON.stringify(overview),
    summary: `${plural(o.crawled_urls, 'URL', 'URLs')}, ${plural(overview.pages.pages_200, 'Seite', 'Seiten')}`,
    preview,
  };
}

// ───────────────────────────── url_report ─────────────────────────────

interface UrlRow {
  id: number;
  done: number;
  url: string;
  status: number;
  redirect_url: string | null;
  [key: string]: unknown;
}

const JSON_COLUMNS = ['h1', 'h2', 'hreflang', 'structured_types'];
const BOOL_COLUMNS = ['blocked', 'indexable', 'mixed_content', 'hsts', 'in_sitemap'];

function findUrl(db: DatabaseSync, args: { url?: unknown; id?: unknown }): UrlRow | null {
  const byId = db.prepare('SELECT * FROM urls WHERE id = ?');
  const byUrl = db.prepare('SELECT * FROM urls WHERE url = ?');
  if (args.id !== undefined && args.id !== null && args.id !== '') {
    const id = Number(args.id);
    return Number.isInteger(id) ? ((byId.get(id) as UrlRow | undefined) ?? null) : null;
  }
  const raw = typeof args.url === 'string' ? args.url.trim() : '';
  if (!raw) return null;
  const candidates: string[] = [];
  const add = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };
  let abs = raw;
  if (!/^https?:\/\//i.test(raw)) {
    const start = crawlRow(db)?.start_url ?? '';
    try {
      abs = new URL(raw.startsWith('/') ? raw : /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : `/${raw}`, start).href;
    } catch {
      abs = raw;
    }
  }
  add(abs);
  try {
    const u = new URL(abs);
    u.hash = '';
    add(u.href);
    const p = u.href;
    add(p.endsWith('/') ? p.slice(0, -1) : `${p}/`);
    const swapped = p.startsWith('https:') ? `http:${p.slice(6)}` : `https:${p.slice(5)}`;
    add(swapped);
    const wwwSwap = new URL(p);
    wwwSwap.hostname = wwwSwap.hostname.startsWith('www.') ? wwwSwap.hostname.slice(4) : `www.${wwwSwap.hostname}`;
    add(wwwSwap.href);
  } catch {
    // keine gültige URL – nur die exakte Suche
  }
  for (const c of candidates) {
    const row = byUrl.get(c) as UrlRow | undefined;
    if (row) return row;
  }
  return null;
}

function redirectChain(db: DatabaseSync, start: UrlRow): { url: string; status: number | null }[] {
  if (!start.redirect_url) return [];
  const hop = db.prepare('SELECT done, status, redirect_url FROM urls WHERE url = ?');
  const hops: { url: string; status: number | null }[] = [{ url: start.url, status: start.status }];
  const seen = new Set([start.url]);
  let target: string | null = start.redirect_url;
  for (let i = 0; i < 10 && target; i++) {
    const url: string = target;
    const next = hop.get(url) as { done: number; status: number; redirect_url: string | null } | undefined;
    const done = next?.done === 1;
    hops.push({ url, status: done ? next.status : null });
    if (seen.has(url) || !done) break;
    seen.add(url);
    target = next.redirect_url;
  }
  return hops;
}

function runUrlReport(db: DatabaseSync, crawlId: string, args: { url?: unknown; id?: unknown }): ToolResult {
  if ((args.id === undefined || args.id === null || args.id === '') && !(typeof args.url === 'string' && args.url.trim())) {
    return fail('Bitte `url` (absolut oder als Pfad) oder `id` angeben.');
  }
  const row = findUrl(db, args);
  if (!row) {
    const what = args.id !== undefined && args.id !== null && args.id !== '' ? `ID ${String(args.id)}` : `„${String(args.url)}“`;
    return fail(
      `URL ${what} ist nicht im Crawl ${crawlId}. Tipp: mit query suchen, z. B. SELECT id, url FROM crawled_urls WHERE url LIKE '%teil%' LIMIT 20.`,
      'URL nicht gefunden',
    );
  }
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === 'v') continue;
    if (k === 'done') continue;
    if (JSON_COLUMNS.includes(k) && typeof v === 'string') record[k] = JSON.parse(v);
    else if (BOOL_COLUMNS.includes(k)) record[k] = v === 1;
    else record[k] = typeof v === 'string' ? cut(v, 1000) : v;
  }
  const d = db.prepare('SELECT headers, h1_all, h2_all, json_ld FROM details WHERE url_id = ?').get(row.id) as
    | { headers: string; h1_all: string; h2_all: string; json_ld: string }
    | undefined;
  const jsonLd = d ? (JSON.parse(d.json_ld) as string[]) : [];

  type LinkOut = { id: number; url: string; type: string; anchor: string; alt: string | null; nofollow: number; status: number | null };
  const cleanLink = (l: LinkOut) => ({
    id: l.id,
    url: l.url,
    type: l.type,
    ...(l.anchor ? { anchor: cut(l.anchor, 150) } : {}),
    ...(l.type === 'img' ? { alt: l.alt === null ? null : cut(l.alt, 150) } : {}),
    ...(l.nofollow ? { nofollow: true } : {}),
    status: l.status,
  });
  const byType = (sql: string) =>
    Object.fromEntries((db.prepare(sql).all(row.id) as { type: string; n: number }[]).map((r) => [r.type, r.n]));

  const inlinks = db
    .prepare(
      `SELECT l.from_id AS id, q.url, l.type, l.anchor, l.alt, l.nofollow, CASE WHEN q.done = 1 THEN q.status END AS status
       FROM links l JOIN urls q ON q.id = l.from_id WHERE l.to_id = ?
       ORDER BY l.type = 'a' DESC, q.depth IS NULL, q.depth, q.inlinks DESC, l.rowid LIMIT ${LINK_TOP}`,
    )
    .all(row.id) as unknown as LinkOut[];
  const outlinks = db
    .prepare(
      `SELECT l.to_id AS id, t.url, l.type, l.anchor, l.alt, l.nofollow, CASE WHEN t.done = 1 THEN t.status END AS status
       FROM links l JOIN urls t ON t.id = l.to_id WHERE l.from_id = ?
       ORDER BY l.type = 'a' DESC,
                CASE WHEN t.done = 1 AND (t.status >= 400 OR (t.status = 0 AND t.blocked = 0)) THEN 0
                     WHEN t.done = 1 AND t.status BETWEEN 300 AND 399 THEN 1 ELSE 2 END,
                l.rowid LIMIT ${LINK_TOP}`,
    )
    .all(row.id) as unknown as LinkOut[];
  const inTotal = count(db, 'SELECT COUNT(*) AS n FROM links WHERE to_id = ?', row.id);
  const outTotal = count(db, 'SELECT COUNT(*) AS n FROM links WHERE from_id = ?', row.id);

  const report = {
    crawl: crawlId,
    ...(row.done ? {} : { note: 'Diese URL wurde entdeckt, aber (noch) nicht abgefragt.' }),
    record,
    headers: d ? (JSON.parse(d.headers) as Record<string, string>) : {},
    h1_all: d ? (JSON.parse(d.h1_all) as string[]) : [],
    h2_all: d ? (JSON.parse(d.h2_all) as string[]) : [],
    json_ld: jsonLd.slice(0, 3).map((b) => cut(b, 1500)),
    ...(jsonLd.length > 3 ? { json_ld_total: jsonLd.length } : {}),
    redirect_chain: redirectChain(db, row),
    inlinks: {
      total: inTotal,
      by_type: byType('SELECT type, COUNT(*) AS n FROM links WHERE to_id = ? GROUP BY type'),
      top: inlinks.map(cleanLink),
    },
    outlinks: {
      total: outTotal,
      by_type: byType('SELECT type, COUNT(*) AS n FROM links WHERE from_id = ? GROUP BY type'),
      top: outlinks.map(cleanLink),
    },
  };
  const preview = [
    `#${row.id} ${row.url}`,
    row.done ? `Status ${row.status} ${String(row.status_text ?? '')} · ${String(row.indexability_reason)}` : 'noch nicht abgefragt',
    row.title ? `Title: ${String(row.title)}` : '',
    `Inlinks ${inTotal} · Outlinks ${outTotal}`,
  ]
    .filter(Boolean)
    .join('\n');
  return { ok: true, text: JSON.stringify(report), summary: oneLine(`${row.done ? row.status : '–'} · ${row.url}`), preview };
}

// ───────────────────────────── list_crawls ─────────────────────────────

export function listCrawls(dataDir: string, currentId: string | null): ToolResult {
  const dir = path.join(dataDir, 'crawls');
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.db'));
  } catch {
    // noch kein Crawl gespeichert
  }
  const crawls: Record<string, unknown>[] = [];
  for (const f of files) {
    const id = f.slice(0, -3);
    if (!isValidCrawlId(id)) continue;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(path.join(dir, f), { readOnly: true, timeout: 2000 });
      const c = crawlRow(db);
      // ohne fertige URL nur der geöffnete und der laufende Crawl
      if (!c || (c.url_count < 1 && id !== currentId && c.status !== 'running')) continue;
      crawls.push({
        id,
        host: c.host,
        start_url: c.start_url,
        mode: c.mode,
        started: fmtDate(c.started_at),
        started_at: c.started_at,
        urls: c.url_count,
        status: STATUS_DE[c.status] ?? c.status,
        open_in_app: id === currentId,
      });
    } catch {
      // halb geschriebene oder fremde Datei
    } finally {
      db?.close();
    }
  }
  crawls.sort((a, b) => Number(b.started_at) - Number(a.started_at));
  for (const c of crawls) delete c.started_at;
  const preview = crawls.length
    ? crawls.map((c) => `${c.open_in_app ? '▶ ' : ''}${c.id} · ${c.host} · ${c.started} · ${c.urls} URLs · ${c.status}`).join('\n')
    : 'Keine gespeicherten Crawls.';
  return {
    ok: true,
    text: JSON.stringify({ open_in_app: currentId, crawls }),
    summary: plural(crawls.length, 'Crawl', 'Crawls'),
    preview,
  };
}

// ───────────────────────────── Einstieg ─────────────────────────────

/** Führt ein Werkzeug aus. Wirft nie: Fehler kommen als `ok: false` mit verständlicher Meldung zurück. */
export async function runTool(name: string, args: Record<string, unknown>, env: ToolEnv): Promise<ToolResult> {
  try {
    switch (name) {
      case 'query':
        if (typeof args.sql !== 'string') return fail('Parameter `sql` fehlt.');
        return await withCrawl(env, args.crawl, (db) => runQuery(db, args.sql as string));
      case 'issues':
        return await withCrawl(env, args.crawl, runIssues);
      case 'crawl_overview':
        return await withCrawl(env, args.crawl, runOverview);
      case 'url_report':
        return await withCrawl(env, args.crawl, (db, id) => runUrlReport(db, id, args));
      case 'list_crawls': {
        let current: string | null = null;
        try {
          current = await env.currentCrawl();
        } catch {
          // ohne Server: nur die Liste
        }
        return listCrawls(env.dataDir, current);
      }
      default:
        return fail(`Unbekanntes Werkzeug „${name}“.`);
    }
  } catch (err) {
    return fail(`Interner Fehler im Werkzeug ${name}: ${(err as Error).message}`);
  }
}
