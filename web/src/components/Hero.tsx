import type { SavedCrawl } from '../../../shared/types.ts';
import { fmtNum, fmtRelative, plural } from '../lib/format.ts';
import { loadCrawl, openSettings, setView, useStore } from '../lib/store.ts';
import { CrawlStatusBadge, DeleteCrawlButton, crawlTitle, useSavedCrawls } from './CrawlsView.tsx';
import { CrawlInput } from './TopBar.tsx';
import { Logo } from './ui.tsx';

const linkCls =
  'rounded-sm text-xs text-fg-3 underline decoration-line-strong underline-offset-4 transition-colors duration-150 hover:text-fg-2 hover:decoration-fg-3';

function SettingsSummary() {
  const c = useStore((s) => s.config);
  const parts = [
    `max. ${fmtNum(c.maxUrls)} URLs`,
    c.maxDepth !== null ? `Tiefe ≤ ${fmtNum(c.maxDepth)}` : null,
    `${c.concurrency} parallel`,
    c.respectRobots ? 'robots.txt wird beachtet' : 'robots.txt wird ignoriert',
    c.crawlSitemaps ? 'Sitemaps an' : 'Sitemaps aus',
  ].filter(Boolean);
  return (
    <button type="button" onClick={() => openSettings(true)} className={linkCls}>
      {parts.join(' · ')}
    </button>
  );
}

function CrawlRow({ c }: { c: SavedCrawl }) {
  return (
    <li className="group relative flex h-12 items-center border-b border-line last:border-b-0">
      <button
        type="button"
        onClick={() => void loadCrawl(c.id)}
        className="flex h-full min-w-0 flex-1 items-center gap-3 rounded-none pr-12 pl-4 text-left transition-colors duration-150 hover:bg-surface-2"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-fg">{crawlTitle(c)}</span>
          <span className="block truncate text-2xs text-fg-3">{c.startUrl}</span>
        </span>
        <span className="shrink-0 text-xs text-fg-2 tnum">{plural(c.urlCount, 'URL', 'URLs')}</span>
        <span className="w-24 shrink-0 text-right text-xs text-fg-3">{fmtRelative(c.startedAt)}</span>
        <span className="w-20 shrink-0 text-right">
          <CrawlStatusBadge status={c.status} />
        </span>
      </button>
      <DeleteCrawlButton crawl={c} className="absolute right-2" />
    </li>
  );
}

function RecentCrawls() {
  const crawls = useSavedCrawls()?.slice(0, 8);
  if (!crawls?.length) return null;
  return (
    <section className="mt-12 w-full">
      <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-2xs font-medium tracking-wider text-fg-3 uppercase">Letzte Crawls</h2>
        <button type="button" onClick={() => setView('crawls')} className={linkCls}>
          Alle Crawls
        </button>
      </div>
      <ul className="overflow-hidden rounded-lg border border-line bg-surface shadow-card">
        {crawls.map((c) => (
          <CrawlRow key={c.id} c={c} />
        ))}
      </ul>
    </section>
  );
}

export function Hero() {
  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="flex min-h-full flex-col items-center justify-center px-4 pt-12 pb-[14vh]">
        <div className="flex w-full max-w-[640px] flex-col items-center">
          <Logo size={48} wordmark={false} />
          <h1 className="mt-6 text-3xl font-semibold tracking-tight text-fg">Website crawlen</h1>
          <p className="mt-2 text-center text-base text-fg-2">
            Screaming Dog durchläuft deine Website wie eine Suchmaschine und zeigt, wo es technisch und inhaltlich hakt.
          </p>
          <div className="mt-8 w-full">
            <CrawlInput variant="hero" />
          </div>
          <div className="mt-3">
            <SettingsSummary />
          </div>
          <RecentCrawls />
        </div>
      </div>
    </div>
  );
}
