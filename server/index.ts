import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BackgroundCrawl, CrawlConfig, CrawlStats, SavedCrawl, SyncResponse } from '../shared/types.ts';
import { createAgent } from './agent/routes.ts';
import { buildConfig, ConfigError, Crawler } from './crawler.ts';
import { createMcp } from './mcp.ts';
import type { CrawlState } from './mcp.ts';
import {
  crawlExists,
  CrawlStore,
  DATA_DIR,
  deleteCrawlFiles,
  emptyStats,
  isValidCrawlId,
  listSavedCrawls,
  newCrawlId,
  readSavedCrawl,
  recoverCrawls,
} from './store.ts';

const PORT = Number(process.env.PORT ?? 4400);

// ───────────────────────────── open and active crawl ─────────────────────────────
//
// Two roles, usually the same crawl:
//   open crawl   – what the UI shows; /api/sync, /api/url, the export and the agent refer to it.
//   active crawl – the one the crawler works on (running or paused). At most one runs.
// Rules: a crawl file never has two CrawlStore instances in this process (opening the file of a
// running crawl would mark it paused), and only the open and the active store are kept open.
// All lifecycle rules live in the functions below; the HTTP API and MCP call the same ones.

let openStore: CrawlStore | null = null;
let active: Crawler | null = null;
/** Changes whenever the list of saved crawls changes (SyncResponse.crawlsRev). */
let crawlsRev = Date.now();

/** A refused lifecycle action; the message is shown to users and models. */
class CrawlError extends Error {
  readonly status: ContentfulStatusCode;
  constructor(status: ContentfulStatusCode, message: string) {
    super(message);
    this.status = status;
  }
}

const crawlsChanged = () => {
  crawlsRev++;
};

/** The crawler of the running crawl, or null. */
function running(): Crawler | null {
  return active && !active.disposed && active.store.status === 'running' ? active : null;
}

/** Live numbers of a store: the crawler's if it is the active crawl. */
function statsOf(store: CrawlStore): CrawlStats {
  return active?.store === store ? active.stats() : store.stats;
}

/** The store of crawl `id` if it is in memory (open or active). */
function storeInMemory(id: string): CrawlStore | null {
  if (openStore?.id === id) return openStore;
  if (active?.store.id === id) return active.store;
  return null;
}

/** Closes `store` unless it is still open or active. */
function release(store: CrawlStore | null): void {
  if (store && store !== openStore && store !== active?.store) store.close();
}

function setOpen(store: CrawlStore | null): void {
  const prev = openStore;
  openStore = store;
  if (prev === store) return;
  release(prev);
  crawlsChanged(); // SavedCrawl.open changed
}

/** Makes `crawler` the active crawl. The previous crawler gives up its crawl: a paused crawl stays paused in its file. */
function setActive(crawler: Crawler | null): void {
  const prev = active;
  active = crawler;
  if (!prev || prev === crawler) return;
  prev.dispose();
  release(prev.store);
}

/** The crawler ended its crawl on its own (or via stop()), or paused it after a database error. */
function onCrawlerChange(crawler: Crawler): void {
  crawlsChanged();
  const { status } = crawler.store;
  if (crawler === active && (status === 'finished' || status === 'stopped')) {
    active = null;
    release(crawler.store);
  }
}

function newCrawler(store: CrawlStore): Crawler {
  const crawler = new Crawler(store);
  crawler.onChange = onCrawlerChange;
  return crawler;
}

function checkId(id: string): void {
  if (!isValidCrawlId(id)) throw new CrawlError(400, 'Ungültige Crawl-ID.');
}

/** Starts a new crawl as the active one; `open` = show it in the app (not for crawls started via MCP). */
function startCrawl(input: unknown, open: boolean): CrawlStore {
  const busy = running();
  if (busy) throw new CrawlError(409, `Es läuft bereits ein Crawl (${busy.store.host}). Bitte zuerst stoppen.`);
  let config: CrawlConfig;
  try {
    config = buildConfig(input);
  } catch (err) {
    if (err instanceof ConfigError) throw new CrawlError(400, err.message);
    throw err;
  }
  const store = CrawlStore.create(newCrawlId(), config);
  const crawler = newCrawler(store);
  setActive(crawler);
  if (open) setOpen(store);
  crawler.start();
  crawlsChanged();
  return store;
}

function pauseOpen(): void {
  const crawler = running();
  if (!crawler || crawler.store !== openStore) throw new CrawlError(409, 'Der geöffnete Crawl läuft nicht.');
  crawler.pause();
  crawlsChanged();
}

function resumeOpen(): void {
  const store = openStore;
  if (!store || store.status !== 'paused') throw new CrawlError(409, 'Der geöffnete Crawl ist nicht pausiert.');
  const busy = running();
  if (busy) throw new CrawlError(409, `Es läuft bereits ein anderer Crawl (${busy.store.host}). Bitte zuerst stoppen oder pausieren.`);
  if (active?.store === store && !active.disposed) {
    active.resume();
  } else {
    // paused in an earlier process, gave way to another crawl, or paused after a database error: rebuild from the file
    const crawler = newCrawler(store);
    setActive(crawler);
    crawler.resumeSaved();
  }
  crawlsChanged();
}

/** Ends a running or paused crawl; its data stays. */
function stopCrawl(id: string): void {
  checkId(id);
  const store = storeInMemory(id);
  if (!store) {
    // paused, and only in its file
    if (!crawlExists(id)) throw new CrawlError(404, 'Gespeicherter Crawl nicht gefunden.');
    const file = CrawlStore.open(id);
    try {
      if (file.status !== 'paused') throw new CrawlError(409, 'Dieser Crawl läuft nicht.');
      file.markStopped();
    } finally {
      file.close();
    }
    crawlsChanged();
    return;
  }
  if (store.status !== 'running' && store.status !== 'paused') throw new CrawlError(409, 'Dieser Crawl läuft nicht.');
  if (active?.store === store && !active.disposed) {
    active.stop(); // onCrawlerChange closes the store unless it is open
    return;
  }
  store.markStopped();
  if (active?.store === store) active = null;
  release(store);
  crawlsChanged();
}

/** Shows a saved crawl in the app; a running crawl keeps going. */
function openCrawl(id: string): void {
  checkId(id);
  if (openStore?.id === id) return;
  const store = storeInMemory(id) ?? (crawlExists(id) ? CrawlStore.open(id) : null);
  if (!store) throw new CrawlError(404, 'Gespeicherter Crawl nicht gefunden.');
  setOpen(store);
}

function deleteCrawl(id: string): void {
  checkId(id);
  if (running()?.store.id === id) throw new CrawlError(409, 'Ein laufender Crawl kann nicht gelöscht werden.');
  if (active?.store.id === id) setActive(null);
  if (openStore?.id === id) setOpen(null);
  if (!deleteCrawlFiles(id)) throw new CrawlError(404, 'Gespeicherter Crawl nicht gefunden.');
  crawlsChanged();
}

function savedOf(store: CrawlStore): SavedCrawl {
  return store.toSavedCrawl(statsOf(store), store === openStore);
}

/** State of a crawl for MCP: from memory if it is open or active, else from its file. */
function crawlState(id: string): CrawlState | null {
  if (!isValidCrawlId(id)) return null;
  const store = storeInMemory(id);
  if (store) return { ...savedOf(store), urlsPerSecond: statsOf(store).urlsPerSecond };
  const saved = readSavedCrawl(id);
  return saved && { ...saved, urlsPerSecond: 0 };
}

// ───────────────────────────── routes ─────────────────────────────

const fail = (c: Context, status: ContentfulStatusCode, error: string) => c.json({ error }, status);

/** Runs a lifecycle action and answers { ok: true } or the refusal. */
function act(c: Context, fn: () => void): Response {
  try {
    fn();
    return c.json({ ok: true });
  } catch (err) {
    if (err instanceof CrawlError) return fail(c, err.status, err.message);
    throw err;
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Hostname of a Host header ("localhost:5173") or an Origin ("http://localhost:5173"); null if unparsable. */
function hostnameOf(value: string, isOrigin: boolean): string | null {
  try {
    return new URL(isOrigin ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}

const app = new Hono();

// Only local callers: a web page must not reach this server (DNS rebinding, cross-site requests).
app.use('*', async (c, next) => {
  const host = c.req.header('host');
  const origin = c.req.header('origin');
  const localHost = host !== undefined && LOCAL_HOSTS.has(hostnameOf(host, false) ?? '');
  const localOrigin = origin === undefined || LOCAL_HOSTS.has(hostnameOf(origin, true) ?? '');
  if (!localHost || !localOrigin) return fail(c, 403, 'Nur lokale Zugriffe sind erlaubt.');
  await next();
});

app.get('/api/sync', (c) => {
  const clientCrawl = c.req.query('crawl') ?? '';
  let since = Math.max(0, Number(c.req.query('since')) || 0);

  const busy = running();
  let background: BackgroundCrawl | null = null;
  if (busy && busy.store !== openStore) {
    const s = busy.stats();
    background = { crawlId: busy.store.id, host: busy.store.host, crawled: s.crawled, queued: s.queued };
  }

  const store = openStore;
  if (!store) {
    const empty: SyncResponse = {
      crawlId: null,
      status: 'idle',
      config: null,
      stats: emptyStats(),
      version: 0,
      rows: [],
      more: false,
      reset: clientCrawl !== '',
      crawlsRev,
      background,
    };
    return c.json(empty);
  }

  // Different crawl, or a client that is ahead of us: start over.
  const reset = (clientCrawl !== '' && clientCrawl !== store.id) || since > store.version;
  if (reset) since = 0;
  const { rows, more, version } = store.sync(since);
  const res: SyncResponse = {
    crawlId: store.id,
    status: store.status,
    config: store.config,
    stats: statsOf(store),
    version,
    rows,
    more,
    reset,
    crawlsRev,
    background,
  };
  return c.json(res);
});

app.post('/api/crawl/start', async (c) => {
  let body: { config?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return fail(c, 400, 'Ungültige Anfrage: JSON erwartet.');
  }
  try {
    return c.json({ crawlId: startCrawl(body?.config, true).id });
  } catch (err) {
    if (err instanceof CrawlError) return fail(c, err.status, err.message);
    throw err;
  }
});

app.post('/api/crawl/pause', (c) => act(c, pauseOpen));
app.post('/api/crawl/resume', (c) => act(c, resumeOpen));
app.post('/api/crawl/stop', (c) =>
  act(c, () => {
    if (!openStore) throw new CrawlError(409, 'Es ist kein Crawl geöffnet.');
    stopCrawl(openStore.id);
  }),
);
app.post('/api/crawl/clear', (c) => act(c, () => setOpen(null)));

app.get('/api/url/:id', (c) => {
  if (!openStore) return fail(c, 404, 'Kein Crawl geladen.');
  const id = Number(c.req.param('id'));
  const detail = Number.isInteger(id) && id >= 0 ? openStore.detail(id) : null;
  if (!detail) return fail(c, 404, 'URL nicht gefunden.');
  return c.json(detail);
});

app.get('/api/export/links.csv', (c) => {
  if (!openStore) return fail(c, 404, 'Kein Crawl geladen.');
  return new Response(openStore.linksCsv(c.req.query('sep') ?? ';'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="links-${openStore.id}.csv"`,
    },
  });
});

app.get('/api/crawls', (c) => {
  const inMemory = [...new Set([openStore, active?.store])].filter((s): s is CrawlStore => !!s).map(savedOf);
  return c.json(listSavedCrawls(inMemory));
});

app.post('/api/crawls/:id/load', (c) => act(c, () => openCrawl(c.req.param('id'))));
app.delete('/api/crawls/:id', (c) => act(c, () => deleteCrawl(c.req.param('id'))));

// Chat-Agent (Pi im RPC-Modus), siehe server/agent/
const agent = createAgent({
  dataDir: DATA_DIR,
  port: PORT,
  currentCrawl: () =>
    openStore && {
      id: openStore.id,
      host: openStore.host,
      startUrl: openStore.startUrl,
      status: openStore.status,
      stats: statsOf(openStore),
      maxUrls: openStore.config.maxUrls,
    },
  urlOf: (id) => openStore?.urlOf(id) ?? null,
});
app.route('/api/agent', agent.app);

// MCP for other agents, see server/mcp.ts
const mcp = createMcp({
  dataDir: DATA_DIR,
  port: PORT,
  openCrawlId: () => openStore?.id ?? null,
  runningCrawlId: () => running()?.store.id ?? null,
  crawlState,
  startCrawl: (config) => startCrawl(config, false).id,
  stopCrawl,
});
app.get('/api/mcp', (c) => c.json(mcp.info()));
app.post('/mcp', (c) => mcp.handle(c));
app.all('/mcp', (c) => {
  c.header('Allow', 'POST');
  return fail(c, 405, 'Der MCP-Endpunkt nimmt nur POST an.');
});

app.all('/api/*', (c) => fail(c, 404, 'Unbekannter Endpunkt.'));
// OAuth discovery of MCP clients must not get the app's index.html
app.all('/.well-known/*', (c) => fail(c, 404, 'Nicht gefunden.'));

if (process.env.NODE_ENV === 'production') {
  const dist = path.join(import.meta.dirname, '..', 'dist');
  app.use('*', serveStatic({ root: dist }));
  app.get('*', async (c) => c.html(await readFile(path.join(dist, 'index.html'), 'utf8')));
}

app.onError((err, c) => {
  console.error(err);
  return fail(c, 500, 'Interner Serverfehler.');
});

// ───────────────────────────── process ─────────────────────────────

let shuttingDown = false;

/** Saves the active crawl as paused (counters, stats), closes all files and exits. */
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const step of [agent.shutdown, mcp.shutdown, () => setActive(null), () => setOpen(null)]) {
    try {
      step();
    } catch (err) {
      console.error(err);
    }
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// A gone parent must not turn a log line into a crash.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

if (process.env.SD_PARENT_WATCH === '1') {
  // The macOS app holds our stdin; when it closes, the app is gone.
  process.stdin.on('data', () => {});
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.stdin.on('error', shutdown);
  process.stdin.resume();
}

recoverCrawls();

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: PORT }, (info) => {
  console.log(`Screaming Dog API läuft auf http://127.0.0.1:${info.port}`);
});
