import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Download, FileCode, FileSpreadsheet, Info, Link2, ListChecks, Search, SearchX, X } from 'lucide-react';
import type { UrlRecord } from '../../../shared/types.ts';
import { COLUMNS } from '../lib/columns.tsx';
import { computeView, useDerived, type Derived } from '../lib/derive.ts';
import { exportIssues, exportLinks, exportSitemap, exportView } from '../lib/export.ts';
import { fmtNum, plural } from '../lib/format.ts';
import { AREA_BY_ID, type FilterDef } from '../lib/registry.ts';
import { select, setFilter, setSearch, toast, useStore, type AreaId } from '../lib/store.ts';
import { DataTable } from './DataTable.tsx';
import { DetailPanel } from './DetailPanel.tsx';
import {
  Button,
  Dot,
  EmptyState,
  IC,
  SEV_TONE,
  SevIcon,
  SOFT_TONE,
  isTyping,
  useClickOutside,
  type Tone,
} from './ui.tsx';

function ExportMenu({ rows, area, filter, d }: { rows: UrlRecord[]; area: AreaId; filter?: FilterDef; d: Derived }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useClickOutside(ref, close, open);

  const def = AREA_BY_ID[area];
  const items = [
    {
      icon: FileSpreadsheet,
      label: 'Diese Ansicht (CSV)',
      run: () => exportView(rows, def.columns, d.ctx, filter ? `${def.label}-${filter.label}` : def.label),
    },
    { icon: Link2, label: 'Alle Links (CSV)', run: exportLinks },
    {
      icon: FileCode,
      label: 'XML-Sitemap',
      run: () => {
        if (!exportSitemap(d.ctx)) toast('Keine indexierbaren HTML-Seiten mit Status 200 gefunden.');
      },
    },
    { icon: ListChecks, label: 'Issue-Übersicht (CSV)', run: () => exportIssues(d.issues, d.ctx) },
  ];

  return (
    <div ref={ref} className="relative">
      <Button icon={Download} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        Export
      </Button>
      {open && (
        <div
          role="menu"
          className="absolute top-full right-0 z-30 mt-1 w-56 rounded-lg border border-line bg-surface p-1 shadow-pop"
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                it.run();
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-fg transition-colors duration-150 hover:bg-surface-3"
            >
              <it.icon {...IC} className="shrink-0 text-fg-2" />
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Chip({
  active,
  label,
  count,
  dot,
  onClick,
}: {
  active: boolean;
  label: string;
  count: number;
  dot?: Tone;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={clsx(
        'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs whitespace-nowrap transition-colors duration-150',
        active
          ? 'border-transparent bg-accent-soft font-medium text-accent-fg'
          : 'border-line bg-surface text-fg hover:bg-surface-2',
        !active && count === 0 && 'opacity-55',
      )}
    >
      {dot && <Dot tone={dot} />}
      {label}
      <span className={clsx('tnum', active ? 'text-accent-fg/80' : 'text-fg-3')}>{fmtNum(count)}</span>
    </button>
  );
}

export function DataView({ area: areaId }: { area: AreaId }) {
  const area = AREA_BY_ID[areaId];
  const d = useDerived();
  const filterId = useStore((s) => s.filters[areaId] ?? 'all');
  const search = useStore((s) => s.searches[areaId] ?? '');
  const sort = useStore((s) => s.sorts[areaId] ?? null);
  const status = useStore((s) => s.status);
  const selectedId = useStore((s) => s.selectedId);
  const deferredSearch = useDeferredValue(search);
  const searchRef = useRef<HTMLInputElement>(null);

  const filter = filterId === 'all' ? undefined : area.filters.find((f) => f.id === filterId);
  const rows = useMemo(
    () => computeView(d, areaId, filter ? filterId : 'all', deferredSearch, sort),
    [d, areaId, filter, filterId, deferredSearch, sort],
  );
  const columns = useMemo(() => area.columns.map((id) => COLUMNS[id]).filter(Boolean), [area]);
  const noSitemap = areaId === 'sitemaps' && !d.ctx.hasSitemap;

  // „/“ fokussiert die Suche, Esc schließt das Detailpanel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (s.settingsOpen || s.listOpen) return;
      if (e.key === '/' && !isTyping(e)) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'Escape') {
        if (e.target === searchRef.current) searchRef.current?.blur();
        else if (!isTyping(e)) select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const running = status === 'running' || status === 'paused';

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="shrink-0 border-b border-line">
        <div className="flex h-12 items-center gap-3 px-4">
          <h1 className="min-w-0 truncate text-lg font-semibold text-fg">{area.label}</h1>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <div className="relative">
              <Search {...IC} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(e) => setSearch(areaId, e.target.value)}
                placeholder="In dieser Ansicht suchen"
                aria-label="In dieser Ansicht suchen"
                className="h-8 w-64 rounded-md border border-line-strong bg-surface pr-12 pl-8 text-sm text-fg placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Suche leeren"
                  title="Suche leeren"
                  onClick={() => setSearch(areaId, '')}
                  className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-fg-3 hover:bg-surface-3 hover:text-fg"
                >
                  <X size={14} strokeWidth={1.75} />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-sm border border-line px-1.5 font-sans text-2xs text-fg-3">
                  /
                </kbd>
              )}
            </div>
            <span className="min-w-16 text-right text-xs whitespace-nowrap text-fg-2 tnum">
              {plural(rows.length, 'URL', 'URLs')}
            </span>
            <ExportMenu rows={rows} area={areaId} filter={filter} d={d} />
          </div>
        </div>

        {noSitemap ? (
          <p className="flex items-center gap-2 px-4 pb-3 text-xs text-fg-3">
            <Info {...IC} className="shrink-0" />
            Keine XML-Sitemap gefunden (oder Sitemap-Crawling ist deaktiviert).
          </p>
        ) : (
          <div className="flex gap-1.5 overflow-x-auto px-4 pb-2.5">
            <Chip
              active={!filter}
              label="Alle"
              count={d.base[areaId] ?? 0}
              onClick={() => setFilter(areaId, 'all')}
            />
            {area.filters.map((f) => {
              const n = d.counts.get(`${areaId}:${f.id}`) ?? 0;
              return (
                <Chip
                  key={f.id}
                  active={filter?.id === f.id}
                  label={f.label}
                  count={n}
                  dot={f.severity && n > 0 ? SEV_TONE[f.severity] : undefined}
                  onClick={() => setFilter(areaId, f.id)}
                />
              );
            })}
          </div>
        )}
      </div>

      {filter?.severity && (
        <div
          className={clsx(
            'flex shrink-0 items-start gap-2 border-b border-line px-4 py-2 text-xs text-fg',
            SOFT_TONE[SEV_TONE[filter.severity]],
          )}
        >
          <SevIcon severity={filter.severity} className="mt-px" />
          <p className="min-w-0">
            <span className="font-semibold">{filter.issue ?? filter.label}</span>
            {' – '}
            {filter.description}
            {filter.fix && (
              <>
                {' · '}
                <span className="font-semibold">Lösung:</span> {filter.fix}
              </>
            )}
          </p>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {rows.length ? (
          <DataTable key={areaId} area={areaId} rows={rows} columns={columns} ctx={d.ctx} />
        ) : (
          <EmptyState
            icon={SearchX}
            title="Keine URLs in dieser Ansicht"
            text={running ? 'Der Crawl läuft noch …' : search ? 'Passe die Suche oder den Filter an.' : undefined}
          />
        )}
      </div>

      {selectedId !== null && <DetailPanel id={selectedId} />}
    </div>
  );
}
