import { create } from 'zustand';
import {
  DEFAULT_CONFIG,
  type BackgroundCrawl,
  type CrawlConfig,
  type CrawlStats,
  type CrawlStatus,
  type SyncResponse,
  type UrlRecord,
} from '../../../shared/types.ts';
import { api } from './api.ts';
import { normalizeInputUrl } from './format.ts';
import { postNative } from './native.ts';

// ─────────────────────────── Zeilen (außerhalb von React) ───────────────────────────

const list: UrlRecord[] = [];
const pos = new Map<number, number>();
let unsorted = false;

/** Alle Zeilen, aufsteigend nach id. Nicht verändern. */
export function getRows(): UrlRecord[] {
  if (unsorted) {
    list.sort((a, b) => a.id - b.id);
    pos.clear();
    list.forEach((r, i) => pos.set(r.id, i));
    unsorted = false;
  }
  return list;
}

export function getRow(id: number): UrlRecord | undefined {
  getRows();
  const i = pos.get(id);
  return i === undefined ? undefined : list[i];
}

function clearRows() {
  list.length = 0;
  pos.clear();
  unsorted = false;
}

function mergeRows(rows: UrlRecord[]) {
  for (const r of rows) {
    const i = pos.get(r.id);
    if (i !== undefined) {
      list[i] = r;
    } else {
      if (list.length && r.id < list[list.length - 1].id) unsorted = true;
      pos.set(r.id, list.length);
      list.push(r);
    }
  }
}

// ──────────────────────────────────── Store ────────────────────────────────────────

export type AreaId =
  | 'internal'
  | 'external'
  | 'response'
  | 'url'
  | 'titles'
  | 'descriptions'
  | 'h1'
  | 'h2'
  | 'content'
  | 'images'
  | 'canonicals'
  | 'directives'
  | 'hreflang'
  | 'sitemaps'
  | 'structured'
  | 'security'
  | 'links';

export type ViewId = 'overview' | 'agent' | 'issues' | 'crawls' | AreaId;
export interface Sort {
  col: string;
  dir: 'asc' | 'desc';
}
export interface Toast {
  id: number;
  text: string;
}
export type Theme = 'light' | 'dark';
export type SettingsTab = 'crawl' | 'agent' | 'mcp';

const EMPTY_STATS: CrawlStats = {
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

interface State {
  crawlId: string | null;
  status: CrawlStatus;
  stats: CrawlStats;
  serverConfig: CrawlConfig | null;
  online: boolean;
  /** Erste Sync-Antwort (oder erster Fehler) ist da. */
  ready: boolean;
  /** Erhöht sich bei jeder Zeilenänderung. */
  rev: number;
  /** Gedrosselte Revision für abgeleitete Daten (max. ~1×/s während des Crawls). */
  viewRev: number;

  view: ViewId;
  /** Ansicht vor „Crawls“; dorthin führt ein zweiter Klick auf „Crawls“ zurück. */
  prevView: ViewId;
  filters: Partial<Record<AreaId, string>>;
  searches: Partial<Record<AreaId, string>>;
  sorts: Partial<Record<AreaId, Sort | null>>;
  colWidths: Record<string, number>;
  selectedId: number | null;
  panelHeight: number;

  config: CrawlConfig;
  theme: Theme;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  listOpen: boolean;
  busy: boolean;
  toasts: Toast[];
  /** Zähler des Servers (SyncResponse.crawlsRev): ändert er sich, laden Crawl-Listen neu. */
  crawlsRev: number;
  /** Laufender Crawl, der nicht der geöffnete ist. */
  background: BackgroundCrawl | null;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* egal */
  }
}

const initialConfig: CrawlConfig = { ...DEFAULT_CONFIG, ...(readJson<Partial<CrawlConfig>>('sd-config') ?? {}) };
const initialTheme: Theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
postNative({ type: 'theme', theme: initialTheme });
const initialPanel = Number(readJson<number>('sd-panel')) || 320;

export const useStore = create<State>(() => ({
  crawlId: null,
  status: 'idle',
  stats: EMPTY_STATS,
  serverConfig: null,
  online: true,
  ready: false,
  rev: 0,
  viewRev: 0,

  view: 'overview',
  prevView: 'overview',
  filters: {},
  searches: {},
  sorts: {},
  colWidths: {},
  selectedId: null,
  panelHeight: initialPanel,

  config: initialConfig,
  theme: initialTheme,
  settingsOpen: false,
  settingsTab: 'crawl',
  listOpen: false,
  busy: false,
  toasts: [],
  crawlsRev: 0,
  background: null,
}));

const set = useStore.setState;
const get = useStore.getState;

// ─────────────────────────────── Gedrosselte Ansicht ───────────────────────────────

let lastViewBump = 0;
let viewTimer: ReturnType<typeof setTimeout> | null = null;

function bumpView(throttle: boolean) {
  const now = Date.now();
  if (!throttle || now - lastViewBump >= 1000) {
    if (viewTimer) clearTimeout(viewTimer);
    viewTimer = null;
    lastViewBump = now;
    set({ viewRev: get().rev });
    return;
  }
  if (viewTimer) return;
  viewTimer = setTimeout(
    () => {
      viewTimer = null;
      lastViewBump = Date.now();
      set({ viewRev: get().rev });
    },
    1000 - (now - lastViewBump),
  );
}

// ─────────────────────────────────── Sync-Schleife ─────────────────────────────────

let since = 0;
let syncCrawl: string | null = null;
let wake: (() => void) | null = null;
let loopStarted = false;
/** kickSync() kam, während eine Abfrage lief: danach nicht schlafen, sondern gleich neu abfragen. */
let kicked = false;

function sleep(ms: number) {
  if (kicked) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      wake = null;
      resolve();
    }
    wake = done;
  });
}

/** Weckt die Sync-Schleife sofort auf (nach Steueraktionen). */
export function kickSync() {
  kicked = true;
  wake?.();
}

/** Übernimmt eine Sync-Antwort. Gibt true zurück, wenn sofort erneut abgefragt werden soll. */
function applySync(res: SyncResponse, sentSince: number): boolean {
  const s = get();
  let changed = false;
  let again = res.more;

  // Anderer Crawl im Server: Store leeren. Ohne reset-Flag enthält die Antwort nur
  // Zeilen ab dem alten `since` – dann verwerfen und sofort ab 0 neu holen.
  const switched = res.crawlId !== syncCrawl;
  if (res.reset || switched || res.crawlId === null) {
    if (list.length) changed = true;
    clearRows();
    since = 0;
  }
  syncCrawl = res.crawlId;

  if (switched && !res.reset && res.crawlId !== null && sentSince > 0) {
    again = true;
  } else if (res.crawlId !== null && res.rows.length) {
    mergeRows(res.rows);
    changed = true;
    since = Math.max(since, res.version);
  } else if (res.crawlId !== null) {
    since = Math.max(since, res.version);
  }

  const patch: Partial<State> = {
    status: res.crawlId ? res.status : 'idle',
    stats: res.stats,
    serverConfig: res.config,
    online: true,
    ready: true,
  };
  if (res.crawlsRev !== s.crawlsRev) patch.crawlsRev = res.crawlsRev;
  const background = res.background ?? null;
  if (JSON.stringify(background) !== JSON.stringify(s.background)) patch.background = background;
  if (res.crawlId !== s.crawlId) {
    patch.crawlId = res.crawlId;
    if (res.crawlId === null) patch.selectedId = null;
    // Eingabe an den (bereinigten) Crawl anpassen, damit „Neu crawlen“ ihn wiederholt.
    if (res.crawlId && res.config) {
      const { mode, startUrl, listUrls } = res.config;
      patch.config = { ...s.config, mode, startUrl: mode === 'spider' ? startUrl : s.config.startUrl, listUrls };
      writeLocal('sd-config', JSON.stringify(patch.config));
    }
  }
  if (changed) patch.rev = s.rev + 1;
  set(patch);

  const statusChanged = s.status !== patch.status;
  if (changed || statusChanged) bumpView(!statusChanged && (again || res.status === 'running'));
  return again;
}

/** Erhöht sich bei lokalen Eingriffen (Schließen); ältere Sync-Antworten werden verworfen. */
let gen = 0;

export function startSyncLoop() {
  if (loopStarted) return;
  loopStarted = true;
  void (async () => {
    for (;;) {
      let delay = 3000;
      const myGen = gen;
      const sentSince = since;
      kicked = false;
      try {
        const res = await api.sync(sentSince, syncCrawl);
        if (myGen !== gen) continue;
        if (applySync(res, sentSince)) continue;
        delay = res.status === 'running' || res.status === 'paused' || res.background ? 800 : 3000;
      } catch {
        set({ online: false, ready: true });
        delay = 2000;
      }
      await sleep(delay);
    }
  })();
}

// ───────────────────────────────────── Aktionen ────────────────────────────────────

let toastId = 0;
export function toast(text: string) {
  const id = ++toastId;
  set({ toasts: [...get().toasts, { id, text }] });
  setTimeout(() => dismissToast(id), 6000);
}
export function dismissToast(id: number) {
  set({ toasts: get().toasts.filter((t) => t.id !== id) });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function setView(view: ViewId) {
  const cur = get().view;
  set(view === 'crawls' && cur !== 'crawls' ? { view, prevView: cur } : { view });
}

/** Knopf „Crawls“: öffnet die Ansicht bzw. führt zurück in die Ansicht davor. */
export function toggleCrawls() {
  const s = get();
  setView(s.view === 'crawls' ? s.prevView : 'crawls');
}

/** Springt in einen Bereich mit aktivem Filter (Suche dort wird geleert). */
export function goTo(area: AreaId, filter = 'all', sort?: Sort) {
  const s = get();
  set({
    view: area,
    filters: { ...s.filters, [area]: filter },
    searches: { ...s.searches, [area]: '' },
    ...(sort ? { sorts: { ...s.sorts, [area]: sort } } : {}),
  });
}

export function setFilter(area: AreaId, filter: string) {
  set({ filters: { ...get().filters, [area]: filter } });
}

export function setSearch(area: AreaId, q: string) {
  set({ searches: { ...get().searches, [area]: q } });
}

export function toggleSort(area: AreaId, col: string) {
  const cur = get().sorts[area];
  let next: Sort | null;
  if (!cur || cur.col !== col) next = { col, dir: 'asc' };
  else if (cur.dir === 'asc') next = { col, dir: 'desc' };
  else next = null;
  set({ sorts: { ...get().sorts, [area]: next } });
}

export function setColWidth(col: string, w: number) {
  set({ colWidths: { ...get().colWidths, [col]: Math.max(56, Math.round(w)) } });
}

export function select(id: number | null) {
  set({ selectedId: id });
}

export function setPanelHeight(h: number) {
  set({ panelHeight: h });
  writeLocal('sd-panel', String(Math.round(h)));
}

export function updateConfig(patch: Partial<CrawlConfig>) {
  const config = { ...get().config, ...patch };
  set({ config });
  writeLocal('sd-config', JSON.stringify(config));
}

export function resetConfig() {
  const { mode, startUrl, listUrls } = get().config;
  updateConfig({ ...DEFAULT_CONFIG, mode, startUrl, listUrls });
}

export function toggleTheme() {
  const theme: Theme = get().theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  writeLocal('sd-theme', theme);
  set({ theme });
  postNative({ type: 'theme', theme });
}

export const openSettings = (open: boolean, tab: SettingsTab = 'crawl') =>
  set(open ? { settingsOpen: true, settingsTab: tab } : { settingsOpen: false });
export const setSettingsTab = (tab: SettingsTab) => set({ settingsTab: tab });
export const openList = (open: boolean) => set({ listOpen: open });

function resetUi(view: ViewId) {
  set({ view, filters: {}, searches: {}, sorts: {}, selectedId: null });
}

async function run(fn: () => Promise<unknown>): Promise<boolean> {
  set({ busy: true });
  try {
    await fn();
    return true;
  } catch (e) {
    toast(errText(e));
    return false;
  } finally {
    set({ busy: false });
    kickSync();
  }
}

/** Startet einen Crawl mit der aktuellen Eingabe. Gibt false zurück, wenn die Eingabe fehlt. */
export async function startCrawl(): Promise<boolean> {
  const { config } = get();
  let cfg = config;
  if (config.mode === 'spider') {
    const url = normalizeInputUrl(config.startUrl);
    if (!url) {
      toast(config.startUrl.trim() ? 'Das sieht nicht nach einer gültigen URL aus.' : 'Gib eine Start-URL ein.');
      return false;
    }
    cfg = { ...config, startUrl: url };
  } else if (!config.listUrls.length) {
    openList(true);
    return false;
  }
  const ok = await run(() => api.start(cfg));
  if (ok) resetUi('internal');
  return ok;
}

// Crawl-Listen laden über crawlsRev aus der nächsten Sync-Antwort neu; run() stößt sie sofort an.
export const pauseCrawl = () => run(api.pause);
export const resumeCrawl = () => run(api.resume);
export const stopCrawl = () => run(api.stop);

export async function clearCrawl() {
  const ok = await run(api.clear);
  if (ok) {
    gen++;
    clearRows();
    since = 0;
    syncCrawl = null;
    set({ crawlId: null, status: 'idle', rev: get().rev + 1 });
    bumpView(false);
    resetUi('overview');
  }
}

/** Öffnet einen Crawl. Ist er schon geöffnet, geht es nur zurück in die Ansicht vor „Crawls“. */
export async function loadCrawl(id: string) {
  const s = get();
  if (id === s.crawlId) {
    if (s.view === 'crawls') set({ view: s.prevView });
    return;
  }
  const ok = await run(() => api.load(id));
  if (ok) resetUi('overview');
}

export async function deleteCrawl(id: string) {
  await run(() => api.remove(id));
}
