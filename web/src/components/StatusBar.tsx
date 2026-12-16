import clsx from 'clsx';
import type { CrawlStatus } from '../../../shared/types.ts';
import { fmtDec, fmtDuration, fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { Badge, Dot, TEXT_TONE, type Tone } from './ui.tsx';

const STATUS: Record<CrawlStatus, { label: string; tone: Tone }> = {
  idle: { label: 'Bereit', tone: 'mute' },
  running: { label: 'Crawl läuft', tone: 'accent' },
  paused: { label: 'Pausiert', tone: 'warn' },
  finished: { label: 'Fertig', tone: 'ok' },
  stopped: { label: 'Gestoppt', tone: 'mute' },
};

export function StatusBar() {
  const online = useStore((s) => s.online);
  const ready = useStore((s) => s.ready);
  const hasCrawl = useStore((s) => s.crawlId !== null);
  const status = useStore((s) => s.status);
  const stats = useStore((s) => s.stats);

  const st = hasCrawl ? STATUS[status] : STATUS.idle;
  const active = status === 'running' || status === 'paused';

  const parts: string[] = [];
  if (hasCrawl) {
    parts.push(`${fmtNum(stats.crawled)} URLs gecrawlt`);
    if (active) {
      parts.push(`${fmtNum(stats.queued)} in Warteschlange`);
      parts.push(`${fmtDec(stats.urlsPerSecond)} URLs/s`);
    }
    parts.push(fmtDuration(stats.elapsedMs));
  }

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-line bg-surface px-3 text-2xs text-fg-2">
      {!online ? (
        <span className="flex items-center gap-1.5 font-medium text-err">
          <Dot tone="err" />
          Server nicht erreichbar
        </span>
      ) : (
        <span className={clsx('flex items-center gap-1.5 font-medium', st.tone === 'mute' ? 'text-fg-2' : TEXT_TONE[st.tone])}>
          <Dot tone={st.tone} className={status === 'running' && hasCrawl ? 'animate-pulse' : undefined} />
          {ready ? st.label : 'Verbinde …'}
        </span>
      )}
      {parts.length > 0 && <span className="truncate tnum">{parts.join(' · ')}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {hasCrawl && stats.limitReached && <Badge tone="warn">Limit erreicht</Badge>}
        {hasCrawl && stats.sitemapUrls > 0 && <span className="tnum">Sitemap: {fmtNum(stats.sitemapUrls)} URLs</span>}
      </span>
    </footer>
  );
}
