import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { History, List, Moon, Pause, Play, RotateCw, SlidersHorizontal, Square, Sun, X } from 'lucide-react';
import {
  clearCrawl,
  loadCrawl,
  openList,
  openSettings,
  pauseCrawl,
  resumeCrawl,
  startCrawl,
  stopCrawl,
  toggleCrawls,
  toggleTheme,
  updateConfig,
  useStore,
} from '../lib/store.ts';
import type { CrawlMode } from '../../../shared/types.ts';
import { fmtNum } from '../lib/format.ts';
import { Button, Dot, IC, IconButton, Logo, Segmented } from './ui.tsx';

const MODES: { id: CrawlMode; label: string }[] = [
  { id: 'spider', label: 'Website' },
  { id: 'list', label: 'Liste' },
];

/** URL-Eingabe mit Modus-Schalter – in der TopBar kompakt, im Hero groß mit Start-Button im Feld. */
export function CrawlInput({ variant }: { variant: 'bar' | 'hero' }) {
  const mode = useStore((s) => s.config.mode);
  const startUrl = useStore((s) => s.config.startUrl);
  const listCount = useStore((s) => s.config.listUrls.length);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const hasCrawl = useStore((s) => s.crawlId !== null);
  const locked = hasCrawl && (status === 'running' || status === 'paused');
  const hero = variant === 'hero';
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (hero && mode === 'spider') inputRef.current?.focus();
  }, [hero, mode]);

  const go = async () => {
    const ok = await startCrawl();
    if (!ok && mode === 'spider') inputRef.current?.focus();
  };

  const modeSwitch = (
    <Segmented items={MODES} value={mode} onChange={(m) => updateConfig({ mode: m })} disabled={locked} />
  );

  const field =
    mode === 'spider' ? (
      <input
        ref={inputRef}
        type="url"
        inputMode="url"
        spellCheck={false}
        autoComplete="off"
        aria-label="Start-URL"
        placeholder="https://example.com"
        value={startUrl}
        disabled={locked}
        onChange={(e) => updateConfig({ startUrl: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !locked && !busy) void go();
        }}
        className={clsx(
          'min-w-0 flex-1 text-fg placeholder:text-fg-3 disabled:opacity-60',
          hero
            ? 'h-full bg-transparent px-2 text-base focus-visible:outline-none'
            : 'h-8 max-w-[720px] rounded-md border border-line-strong bg-surface px-2.5 text-sm',
        )}
      />
    ) : (
      <button
        type="button"
        disabled={locked}
        onClick={() => openList(true)}
        className={clsx(
          'flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-60',
          hero
            ? 'h-10 rounded-md px-2 text-base hover:bg-surface-2'
            : 'h-8 max-w-[720px] rounded-md border border-line-strong bg-surface px-2.5 text-sm hover:bg-surface-2',
        )}
      >
        <List {...IC} className="shrink-0 text-fg-3" />
        {listCount ? (
          <span className="truncate text-fg">
            {fmtNum(listCount)} {listCount === 1 ? 'URL' : 'URLs'} <span className="text-fg-3">· bearbeiten</span>
          </span>
        ) : (
          <span className="truncate text-fg-3">URLs einfügen…</span>
        )}
      </button>
    );

  if (hero) {
    return (
      <div className="flex h-14 w-full items-center gap-2 rounded-xl border border-line-strong bg-surface px-2 shadow-card focus-within:border-accent">
        {modeSwitch}
        {field}
        <Button variant="primary" icon={Play} disabled={busy} onClick={() => void go()} className="h-10 px-4">
          Start
        </Button>
      </div>
    );
  }
  return (
    <>
      {modeSwitch}
      {field}
    </>
  );
}

function CrawlActions() {
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  if (status === 'running')
    return (
      <>
        <Button icon={Pause} disabled={busy} onClick={() => void pauseCrawl()}>
          Pause
        </Button>
        <Button icon={Square} disabled={busy} onClick={() => void stopCrawl()}>
          Stopp
        </Button>
      </>
    );
  if (status === 'paused')
    return (
      <>
        <Button variant="primary" icon={Play} disabled={busy} onClick={() => void resumeCrawl()}>
          Fortsetzen
        </Button>
        <Button icon={Square} disabled={busy} onClick={() => void stopCrawl()}>
          Stopp
        </Button>
      </>
    );
  if (status === 'finished' || status === 'stopped')
    return (
      <>
        <Button variant="primary" icon={RotateCw} disabled={busy} onClick={() => void startCrawl()}>
          Neu crawlen
        </Button>
        <Button variant="ghost" icon={X} disabled={busy} onClick={() => void clearCrawl()}>
          Schließen
        </Button>
      </>
    );
  return (
    <Button variant="primary" icon={Play} disabled={busy} onClick={() => void startCrawl()}>
      Start
    </Button>
  );
}

function ProgressLine() {
  const status = useStore((s) => s.status);
  const crawled = useStore((s) => s.stats.crawled);
  const queued = useStore((s) => s.stats.queued);
  const [phase, setPhase] = useState<'none' | 'full' | 'fade'>('none');
  const prev = useRef(status);

  useEffect(() => {
    const was = prev.current;
    prev.current = status;
    if ((was === 'running' || was === 'paused') && status === 'finished') {
      setPhase('full');
      const t1 = setTimeout(() => setPhase('fade'), 700);
      const t2 = setTimeout(() => setPhase('none'), 1300);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
    if (status === 'running') setPhase('none');
  }, [status]);

  const active = status === 'running' || status === 'paused';
  const pct = active ? (crawled / Math.max(1, crawled + queued)) * 100 : 100;
  const visible = active || phase === 'full';
  if (!active && phase === 'none') return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5">
      <div
        className={clsx(
          'h-full bg-accent transition-[width,opacity] duration-500 ease-out',
          status === 'paused' && 'opacity-60',
        )}
        style={{ width: `${pct}%`, opacity: visible ? undefined : 0 }}
      />
    </div>
  );
}

/** Crawl, der läuft, aber nicht geöffnet ist (z. B. per MCP gestartet). */
function BackgroundCrawlButton() {
  const bg = useStore((s) => s.background);
  if (!bg) return null;
  return (
    <button
      type="button"
      onClick={() => void loadCrawl(bg.crawlId)}
      title="Dieser Crawl läuft im Hintergrund. Klicken, um ihn zu öffnen."
      className="mr-1.5 inline-flex h-8 max-w-[260px] min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-xs transition-colors duration-150 hover:bg-surface-2 max-xl:max-w-[180px]"
    >
      <Dot tone="accent" className="animate-pulse" />
      <span className="min-w-0 truncate font-medium text-fg">{bg.host || 'Crawl'}</span>
      <span className="shrink-0 text-fg-3 tnum">{fmtNum(bg.crawled)} URLs</span>
    </button>
  );
}

function CrawlsButton() {
  const active = useStore((s) => s.view === 'crawls');
  // Eng wird es nur mit geöffnetem Crawl plus Hintergrund-Anzeige: dann unter 1280 px nur das Icon.
  const compact = useStore((s) => s.crawlId !== null && s.background !== null);
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={toggleCrawls}
      title={compact ? 'Crawls' : undefined}
      className={clsx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-150',
        compact && 'max-xl:px-2',
        active ? 'bg-accent-soft text-accent-fg' : 'text-fg-2 hover:bg-surface-3 hover:text-fg',
      )}
    >
      <History {...IC} />
      <span className={compact ? 'max-xl:sr-only' : undefined}>Crawls</span>
    </button>
  );
}

export function TopBar() {
  const hasCrawl = useStore((s) => s.crawlId !== null);
  const theme = useStore((s) => s.theme);

  return (
    <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
      <div className="w-[220px] shrink-0">
        <Logo />
      </div>
      {hasCrawl && (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <CrawlInput variant="bar" />
          <CrawlActions />
        </div>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-0.5 pl-2">
        <BackgroundCrawlButton />
        <CrawlsButton />
        <IconButton icon={SlidersHorizontal} label="Einstellungen" onClick={() => openSettings(true)} />
        <IconButton
          icon={theme === 'dark' ? Sun : Moon}
          label={theme === 'dark' ? 'Helles Design' : 'Dunkles Design'}
          onClick={toggleTheme}
        />
      </div>
      {hasCrawl && <ProgressLine />}
    </header>
  );
}
