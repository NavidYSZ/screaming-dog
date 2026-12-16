import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { History, Plus, Search, Trash2, X } from 'lucide-react';
import type { CrawlStatus, SavedCrawl } from '../../../shared/types.ts';
import { api } from '../lib/api.ts';
import { fmtBytes, fmtDateTime, fmtDuration, fmtNum, fmtRelative, plural } from '../lib/format.ts';
import { clearCrawl, deleteCrawl, loadCrawl, setView, useStore } from '../lib/store.ts';
import { Badge, Button, Dot, EmptyState, IC, inputCls, type Tone } from './ui.tsx';

// ─────────────────────── Gemeinsam mit „Letzte Crawls“ (Hero) ───────────────────────

export const STATUS_BADGE: Record<CrawlStatus, { tone: Tone; label: string }> = {
  idle: { tone: 'mute', label: 'Leer' },
  running: { tone: 'accent', label: 'Läuft' },
  paused: { tone: 'warn', label: 'Pausiert' },
  finished: { tone: 'ok', label: 'Fertig' },
  stopped: { tone: 'mute', label: 'Gestoppt' },
};

export function CrawlStatusBadge({ status }: { status: CrawlStatus }) {
  const b = STATUS_BADGE[status] ?? STATUS_BADGE.finished;
  return (
    <Badge tone={b.tone}>
      {status === 'running' && <Dot tone="accent" className="mr-1.5 animate-pulse" />}
      {b.label}
    </Badge>
  );
}

export const crawlTitle = (c: SavedCrawl) => (c.mode === 'list' ? `${c.host || 'URL-Liste'} · Liste` : c.host);

/** Löschen in zwei Schritten; erscheint bei Hover/Fokus der Zeile (`group`). Nicht für laufende Crawls. */
export function DeleteCrawlButton({ crawl, className }: { crawl: SavedCrawl; className?: string }) {
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (crawl.status === 'running') return null;

  return (
    <button
      type="button"
      aria-label={confirm ? 'Wirklich löschen?' : 'Crawl löschen'}
      title={confirm ? 'Wirklich löschen?' : 'Crawl löschen'}
      onClick={() => {
        if (confirm) {
          setConfirm(false);
          void deleteCrawl(crawl.id);
        } else {
          setConfirm(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setConfirm(false), 3000);
        }
      }}
      onMouseLeave={() => setConfirm(false)}
      className={clsx(
        'inline-flex h-8 items-center justify-center gap-1 rounded-md text-xs font-medium transition-[opacity,background-color] duration-150 focus-visible:opacity-100',
        confirm
          ? 'bg-err-soft px-2.5 text-err opacity-100'
          : 'w-8 text-fg-3 opacity-0 group-hover:opacity-100 hover:bg-surface-3 hover:text-err',
        className,
      )}
    >
      {confirm ? 'Wirklich?' : <Trash2 {...IC} />}
    </button>
  );
}

/**
 * Gespeicherte Crawls (neueste zuerst). Lädt neu, wenn sich crawlsRev ändert, und alle 2 s,
 * solange einer läuft. Bis die neue Liste da ist, bleibt die alte stehen; null = noch nicht geladen.
 */
export function useSavedCrawls(): SavedCrawl[] | null {
  const crawlsRev = useStore((s) => s.crawlsRev);
  const online = useStore((s) => s.online);
  const [crawls, setCrawls] = useState<SavedCrawl[] | null>(null);
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    api
      .crawls()
      .then((list) => my === seq.current && setCrawls(list))
      .catch(() => my === seq.current && setCrawls((prev) => prev ?? []));
  }, []);

  useEffect(load, [load, crawlsRev, online]);

  const running = !!crawls?.some((c) => c.status === 'running');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [running, load]);

  return crawls;
}

// ─────────────────────────────────── Ansicht ───────────────────────────────────

const COL = {
  started: 'w-36 shrink-0',
  urls: 'w-[104px] shrink-0 text-right',
  // Dauer und Größe weichen in schmalen Fenstern der Website-Spalte.
  duration: 'hidden w-20 shrink-0 text-right @4xl:block',
  size: 'hidden w-20 shrink-0 text-right @4xl:block',
  status: 'w-[104px] shrink-0',
};

function newCrawl() {
  if (useStore.getState().crawlId) void clearCrawl();
  else setView('overview');
}

function CrawlRow({ c, open }: { c: SavedCrawl; open: boolean }) {
  const active = c.status === 'running' || c.status === 'paused';
  return (
    <li className="group relative h-12 border-b border-line last:border-b-0">
      {open && <span aria-hidden className="absolute inset-y-0 left-0 z-10 w-0.5 bg-accent" />}
      <button
        type="button"
        onClick={() => void loadCrawl(c.id)}
        title={open ? 'Zurück zum geöffneten Crawl' : undefined}
        className="flex h-full w-full items-center gap-4 pr-12 pl-4 text-left transition-colors duration-150 hover:bg-surface-2"
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-fg">{crawlTitle(c)}</span>
            {open && <Badge tone="accent">Geöffnet</Badge>}
          </span>
          <span className="block truncate text-2xs text-fg-3">{c.startUrl}</span>
        </span>
        <span className={clsx(COL.started, 'text-xs text-fg-2 tnum')} title={fmtRelative(c.startedAt)}>
          {fmtDateTime(c.startedAt)}
        </span>
        <span className={COL.urls}>
          <span className="block text-xs text-fg tnum">{fmtNum(c.urlCount)}</span>
          {active ? (
            <span className="block text-2xs text-fg-3 tnum">{fmtNum(c.queued)} wartend</span>
          ) : c.limitReached ? (
            <span className="block text-2xs text-warn">Limit erreicht</span>
          ) : null}
        </span>
        <span className={clsx(COL.duration, 'text-xs text-fg-2 tnum')}>{fmtDuration(c.elapsedMs)}</span>
        <span className={clsx(COL.size, 'text-xs text-fg-3 tnum')}>{fmtBytes(c.sizeBytes)}</span>
        <span className={COL.status}>
          <CrawlStatusBadge status={c.status} />
        </span>
      </button>
      <DeleteCrawlButton crawl={c} className="absolute top-2 right-2" />
    </li>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <Search {...IC} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onChange('');
        }}
        placeholder="Website suchen …"
        aria-label="Website suchen"
        spellCheck={false}
        className={clsx(inputCls, 'w-64 pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden')}
      />
      {value && (
        <button
          type="button"
          aria-label="Suche leeren"
          title="Suche leeren"
          onClick={() => onChange('')}
          className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-fg-3 hover:bg-surface-3 hover:text-fg"
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

export function CrawlsView() {
  const crawls = useSavedCrawls();
  const openId = useStore((s) => s.crawlId);
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();
  const shown = crawls && q ? crawls.filter((c) => c.host.toLowerCase().includes(q) || c.startUrl.toLowerCase().includes(q)) : crawls;
  const empty = crawls !== null && crawls.length === 0;

  let summary = '';
  if (crawls?.length) {
    const hosts = new Set(crawls.map((c) => c.host.toLowerCase()).filter(Boolean)).size;
    const bytes = crawls.reduce((sum, c) => sum + c.sizeBytes, 0);
    summary = [plural(crawls.length, 'Crawl', 'Crawls'), plural(hosts, 'Website', 'Websites'), bytes ? fmtBytes(bytes) : null]
      .filter(Boolean)
      .join(' · ');
  }

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1080px] flex-col gap-4 px-6 py-8">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-fg">Crawls</h1>
            <p className="mt-1 min-h-5 text-sm text-fg-2 tnum">{summary}</p>
          </div>
          {!empty && (
            <div className="flex items-center gap-2">
              <SearchField value={query} onChange={setQuery} />
              <Button variant="primary" icon={Plus} onClick={newCrawl}>
                Neuer Crawl
              </Button>
            </div>
          )}
        </header>

        {empty ? (
          <div className="flex flex-col items-center rounded-lg border border-line bg-surface pb-10 shadow-card">
            <EmptyState
              icon={History}
              title="Noch keine Crawls"
              text="Starte einen Crawl. Er wird automatisch gespeichert und erscheint hier."
            />
            <Button variant="primary" icon={Plus} onClick={newCrawl}>
              Neuer Crawl
            </Button>
          </div>
        ) : (
          shown && (
            <>
              <div className="@container overflow-hidden rounded-lg border border-line bg-surface shadow-card">
                <div className="flex h-8 items-center gap-4 border-b border-line bg-surface-2 pr-12 pl-4 text-2xs font-medium text-fg-2">
                  <span className="min-w-0 flex-1">Website</span>
                  <span className={COL.started}>Gestartet</span>
                  <span className={COL.urls}>URLs</span>
                  <span className={COL.duration}>Dauer</span>
                  <span className={COL.size}>Größe</span>
                  <span className={COL.status}>Status</span>
                </div>
                {shown.length ? (
                  <ul>
                    {shown.map((c) => (
                      <CrawlRow key={c.id} c={c} open={c.id === openId} />
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-10 text-center text-sm text-fg-3">Keine Website passt zu „{query.trim()}“.</p>
                )}
              </div>
              <p className="px-1 text-2xs text-fg-3">Jeder Crawl wird automatisch gespeichert und bleibt, bis du ihn löschst.</p>
            </>
          )
        )}
      </div>
    </div>
  );
}
