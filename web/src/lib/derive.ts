/**
 * Abgeleitete Daten: Kontext (Indizes, Duplikat-Maps), Zählungen aller Filter,
 * Issue-Liste und die gefilterte/sortierte Ansicht eines Bereichs.
 * Alles wird pro `viewRev` einmal berechnet und gecacht.
 */
import type { UrlRecord } from '../../../shared/types.ts';
import { AREAS, SEVERITY_RANK, type AreaDef, type FilterDef, type Severity } from './registry.ts';
import { getRows, useStore, type AreaId, type Sort } from './store.ts';
import { COLUMNS } from './columns.tsx';

export interface Ctx {
  rows: UrlRecord[];
  byUrl: Map<string, UrlRecord>;
  dupTitle: Map<string, number>;
  dupDesc: Map<string, number>;
  dupH1: Map<string, number>;
  dupHash: Map<string, number>;
  hasSitemap: boolean;
}

export interface IssueHit {
  area: AreaDef;
  filter: FilterDef;
  severity: Severity;
  count: number;
  base: number;
}

export interface Derived {
  rev: number;
  ctx: Ctx;
  /** Zeilen in der Basis eines Bereichs. */
  base: Record<AreaId, number>;
  /** Treffer je Filter, Schlüssel `${area}:${filter}`. */
  counts: Map<string, number>;
  /** Issues mit Treffern, sortiert nach Schweregrad und Anzahl. */
  issues: IssueHit[];
  /** Höchster Schweregrad mit Treffern je Bereich. */
  areaSeverity: Partial<Record<AreaId, Severity>>;
}

function bump(map: Map<string, number>, v: string | null | undefined) {
  const t = v?.trim();
  if (t) map.set(t, (map.get(t) ?? 0) + 1);
}

function buildCtx(): Ctx {
  const rows = getRows().slice();
  const byUrl = new Map<string, UrlRecord>();
  const dupTitle = new Map<string, number>();
  const dupDesc = new Map<string, number>();
  const dupH1 = new Map<string, number>();
  const dupHash = new Map<string, number>();
  for (const r of rows) {
    byUrl.set(r.url, r);
    if (r.indexable && r.scope === 'internal' && r.kind === 'html' && r.status === 200) {
      bump(dupTitle, r.title);
      bump(dupDesc, r.metaDescription);
      bump(dupH1, r.h1[0]);
      bump(dupHash, r.hash);
    }
  }
  return {
    rows,
    byUrl,
    dupTitle,
    dupDesc,
    dupH1,
    dupHash,
    hasSitemap: useStore.getState().stats.sitemapUrls > 0,
  };
}

let cache: Derived | null = null;

export function getDerived(rev: number): Derived {
  if (cache && cache.rev === rev && cache.ctx.hasSitemap === useStore.getState().stats.sitemapUrls > 0) return cache;
  const ctx = buildCtx();

  const base = {} as Record<AreaId, number>;
  const baseArr = AREAS.map(() => 0);
  const filterArr = AREAS.map((a) => a.filters.map(() => 0));
  for (const r of ctx.rows) {
    for (let a = 0; a < AREAS.length; a++) {
      const area = AREAS[a];
      if (!area.base(r, ctx)) continue;
      baseArr[a]++;
      const fs = area.filters;
      const fc = filterArr[a];
      for (let f = 0; f < fs.length; f++) if (fs[f].test(r, ctx)) fc[f]++;
    }
  }

  const counts = new Map<string, number>();
  const issues: IssueHit[] = [];
  const areaSeverity: Partial<Record<AreaId, Severity>> = {};
  AREAS.forEach((area, a) => {
    base[area.id] = baseArr[a];
    area.filters.forEach((f, i) => {
      const n = filterArr[a][i];
      counts.set(`${area.id}:${f.id}`, n);
      if (f.severity && n > 0) {
        issues.push({ area, filter: f, severity: f.severity, count: n, base: baseArr[a] });
        const cur = areaSeverity[area.id];
        if (!cur || SEVERITY_RANK[f.severity] < SEVERITY_RANK[cur]) areaSeverity[area.id] = f.severity;
      }
    });
  });
  issues.sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || y.count - x.count);

  cache = { rev, ctx, base, counts, issues, areaSeverity };
  return cache;
}

export function useDerived(): Derived {
  const rev = useStore((s) => s.viewRev);
  useStore((s) => s.stats.sitemapUrls > 0);
  return getDerived(rev);
}

// ───────────────────────────────── Ansicht eines Bereichs ─────────────────────────────────

const hay = new WeakMap<UrlRecord, string>();
function haystack(r: UrlRecord): string {
  let h = hay.get(r);
  if (h === undefined) {
    h = `${r.url}\n${r.title ?? ''}\n${r.h1[0] ?? ''}\n${r.metaDescription ?? ''}`.toLowerCase();
    hay.set(r, h);
  }
  return h;
}

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

export function computeView(
  d: Derived,
  areaId: AreaId,
  filterId: string,
  search: string,
  sort: Sort | null | undefined,
): UrlRecord[] {
  const area = AREAS.find((a) => a.id === areaId)!;
  const { ctx } = d;
  const filter = filterId === 'all' ? undefined : area.filters.find((f) => f.id === filterId);
  const q = search.trim().toLowerCase();
  const out: UrlRecord[] = [];
  for (const r of ctx.rows) {
    if (!area.base(r, ctx)) continue;
    if (filter && !filter.test(r, ctx)) continue;
    if (q && !haystack(r).includes(q)) continue;
    out.push(r);
  }
  const col = sort ? COLUMNS[sort.col] : undefined;
  if (!sort || !col) return out;

  const keyed = out.map((r) => ({ r, k: col.sort(r, ctx) }));
  const dir = sort.dir === 'asc' ? 1 : -1;
  keyed.sort((a, b) => {
    const ak = a.k;
    const bk = b.k;
    const aEmpty = ak === null || ak === '';
    const bEmpty = bk === null || bk === '';
    if (aEmpty || bEmpty) return aEmpty === bEmpty ? a.r.id - b.r.id : aEmpty ? 1 : -1;
    const c = typeof ak === 'number' && typeof bk === 'number' ? ak - bk : collator.compare(String(ak), String(bk));
    return c ? c * dir : a.r.id - b.r.id;
  });
  return keyed.map((x) => x.r);
}
