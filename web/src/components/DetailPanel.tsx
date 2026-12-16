import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import clsx from 'clsx';
import { ArrowDown, Check, Clock, Copy, ExternalLink, X } from 'lucide-react';
import type { LinkRow, LinkType, UrlDetail, UrlRecord } from '../../../shared/types.ts';
import { api } from '../lib/api.ts';
import { Indexability, KIND_LABEL } from '../lib/columns.tsx';
import { useDerived, type Ctx } from '../lib/derive.ts';
import { fmtBytes, fmtNum, hostOf, splitUrl } from '../lib/format.ts';
import { copyText } from '../lib/native.ts';
import { isHtmlOk } from '../lib/registry.ts';
import { getRow, select, setPanelHeight, useStore } from '../lib/store.ts';
import { Badge, Empty, IconButton, StatusBadge, TEXT_TONE, type Tone } from './ui.tsx';

type TabId = 'details' | 'inlinks' | 'outlinks' | 'images' | 'serp' | 'headers' | 'redirect' | 'structured' | 'hreflang';

const LINK_TYPE: Record<LinkType, string> = {
  a: 'Link',
  img: 'Bild',
  css: 'CSS',
  js: 'JS',
  iframe: 'iframe',
  canonical: 'Canonical',
  hreflang: 'Hreflang',
  redirect: 'Redirect',
};

// ─────────────────────────────────── Details ───────────────────────────────────

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h4 className="mb-2 text-2xs font-medium tracking-wider text-fg-3 uppercase">{title}</h4>
      <dl className="grid grid-cols-[136px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">{children}</dl>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-2">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children ?? <Empty />}</dd>
    </>
  );
}

const val = (v: string | null | undefined) => (v && v.trim() ? v : null);
const withLen = (v: string | null | undefined) =>
  val(v) ? (
    <>
      {v} <span className="whitespace-nowrap text-fg-3">· {fmtNum(v!.trim().length)} Zeichen</span>
    </>
  ) : null;

function HeadingList({ items }: { items: string[] }) {
  if (!items.length) return null;
  if (items.length === 1) return <>{withLen(items[0])}</>;
  return (
    <ol className="flex flex-col gap-0.5">
      {items.map((h, i) => (
        <li key={i}>
          <span className="text-fg-3 tnum">{i + 1}. </span>
          {h}
        </li>
      ))}
    </ol>
  );
}

function NotFetched() {
  return (
    <div className="m-4 flex items-start gap-2.5 rounded-md border border-line bg-surface-2 px-3 py-2.5 text-xs text-fg-2">
      <Clock size={14} strokeWidth={1.75} className="mt-px shrink-0 text-fg-3" />
      <p>
        <span className="font-medium text-fg">Noch nicht abgefragt.</span> Die URL steht noch in der Warteschlange oder
        liegt außerhalb der Crawl-Einstellungen. Verweise auf sie siehst du unter Inlinks.
      </p>
    </div>
  );
}

function DetailsTab({ d }: { d: UrlDetail }) {
  const r = d.record;
  if (r.v === 0) return <NotFetched />;
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-6 p-4 @3xl:grid-cols-2">
      <Group title="Antwort">
        <Row label="Status">
          <StatusBadge status={r.status} blocked={r.blocked} />
        </Row>
        <Row label="Statustext">{val(r.statusText)}</Row>
        <Row label="Inhaltstyp">{val(r.contentType)}</Row>
        <Row label="Größe">{r.size ? fmtBytes(r.size) : null}</Row>
        <Row label="Antwortzeit">{r.responseTime ? `${fmtNum(r.responseTime)} ms` : null}</Row>
        <Row label="Weiterleitungsziel">{val(r.redirectUrl)}</Row>
      </Group>
      <Group title="Indexierung">
        <Row label="Indexierbarkeit">
          <Indexability r={r} />
        </Row>
        <Row label="Canonical">{val(r.canonical)}</Row>
        <Row label="Meta Robots">{val(r.metaRobots)}</Row>
        <Row label="X-Robots-Tag">{val(r.xRobotsTag)}</Row>
        <Row label="In Sitemap">{r.inSitemap ? 'Ja' : 'Nein'}</Row>
      </Group>
      <Group title="On-Page">
        <Row label="Title">{withLen(r.title)}</Row>
        <Row label="Meta Description">{withLen(r.metaDescription)}</Row>
        <Row label={d.h1All.length > 1 ? `H1 (${d.h1All.length})` : 'H1'}>
          <HeadingList items={d.h1All.length ? d.h1All : r.h1} />
        </Row>
        <Row label={d.h2All.length > 1 ? `H2 (${d.h2All.length})` : 'H2'}>
          <HeadingList items={d.h2All.length ? d.h2All : r.h2} />
        </Row>
        <Row label="Wörter">{r.kind === 'html' ? fmtNum(r.wordCount) : null}</Row>
        <Row label="Sprache">{val(r.lang)}</Row>
      </Group>
      <Group title="Struktur">
        <Row label="Typ">{KIND_LABEL[r.kind]}</Row>
        <Row label="Tiefe">{r.depth === null ? null : fmtNum(r.depth)}</Row>
        <Row label="Inlinks">{fmtNum(r.inlinks)}</Row>
        <Row label="Outlinks">{fmtNum(r.outlinks)}</Row>
        <Row label="Externe Outlinks">{fmtNum(r.externalOutlinks)}</Row>
      </Group>
    </div>
  );
}

// ─────────────────────────────────── Link-Tabellen ─────────────────────────────

function LinkUrl({ link }: { link: Pick<LinkRow, 'id' | 'url' | 'scope'> }) {
  const [host, path] = splitUrl(link.url);
  return (
    <button
      type="button"
      title={link.url}
      onClick={() => select(link.id)}
      className="min-w-0 truncate rounded-sm text-left hover:underline hover:decoration-fg-3 hover:underline-offset-2"
    >
      {link.scope === 'internal' ? (
        <>
          <span className="text-fg-3">{host}</span>
          <span className="text-fg">{path}</span>
        </>
      ) : (
        <span className="text-fg">{link.url}</span>
      )}
    </button>
  );
}

const missingAlt = (l: LinkRow) => l.alt === null || !l.alt.trim();

interface LinkCol {
  label: string;
  width: string;
  render: (l: LinkRow) => ReactNode;
  align?: 'right';
}

function LinkTable({ links, total, cols, emptyText }: { links: LinkRow[]; total: number; cols: LinkCol[]; emptyText: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: links.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 28,
    overscan: 10,
    paddingStart: 28,
  });
  const template = cols.map((c) => c.width).join(' ');

  if (!links.length) return <p className="p-4 text-xs text-fg-3">{emptyText}</p>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {total > links.length && (
        <p className="shrink-0 border-b border-line bg-surface-2 px-4 py-1.5 text-2xs text-fg-2">
          {fmtNum(links.length)} von {fmtNum(total)} angezeigt
        </p>
      )}
      <div ref={ref} className="relative min-h-0 flex-1 overflow-auto">
        <div className="relative w-full" style={{ height: v.getTotalSize() }}>
          <div
            className="sticky top-0 z-10 grid h-7 items-center gap-3 border-b border-line bg-surface-2 px-4 text-2xs font-medium text-fg-2"
            style={{ gridTemplateColumns: template }}
          >
            {cols.map((c) => (
              <span key={c.label} className={clsx('truncate', c.align === 'right' && 'text-right')}>
                {c.label}
              </span>
            ))}
          </div>
          {v.getVirtualItems().map((vi) => {
            const l = links[vi.index];
            return (
              <div
                key={vi.key}
                className="absolute left-0 grid w-full items-center gap-3 border-b border-line px-4 text-xs hover:bg-surface-2"
                style={{ top: vi.start, height: 28, gridTemplateColumns: template }}
              >
                {cols.map((c) => (
                  <div key={c.label} className={clsx('flex min-w-0 items-center gap-1', c.align === 'right' && 'justify-end')}>
                    {c.render(l)}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const LINK_COLS: LinkCol[] = [
  { label: 'Typ', width: '76px', render: (l) => <Badge>{LINK_TYPE[l.type]}</Badge> },
  { label: 'URL', width: 'minmax(0,2fr)', render: (l) => <LinkUrl link={l} /> },
  {
    label: 'Ankertext / Alt-Text',
    width: 'minmax(0,1fr)',
    render: (l) => {
      const t = l.type === 'img' ? l.alt : l.anchor;
      return t && t.trim() ? (
        <span className="truncate" title={t}>
          {t}
        </span>
      ) : (
        <Empty />
      );
    },
  },
  { label: 'Rel', width: '64px', render: (l) => (l.nofollow ? <Badge tone="warn">nofollow</Badge> : null) },
  { label: 'Status', width: '72px', align: 'right', render: (l) => <StatusBadge status={l.status} /> },
];

const IMAGE_COLS: LinkCol[] = [
  { label: 'URL', width: 'minmax(0,2fr)', render: (l) => <LinkUrl link={l} /> },
  {
    label: 'Alt-Text',
    width: 'minmax(0,1fr)',
    render: (l) =>
      missingAlt(l) ? (
        <Badge tone="warn">{l.alt === null ? 'fehlt' : 'leer'}</Badge>
      ) : (
        <span className="truncate" title={l.alt!}>
          {l.alt}
        </span>
      ),
  },
  { label: 'Status', width: '72px', align: 'right', render: (l) => <StatusBadge status={l.status} /> },
];

// ─────────────────────────────────── SERP-Snippet ──────────────────────────────

let canvas: HTMLCanvasElement | null = null;
function measure(text: string, font: string): number {
  canvas ??= document.createElement('canvas');
  const c = canvas.getContext('2d')!;
  c.font = font;
  return c.measureText(text).width;
}

function truncatePx(text: string, max: number, font: string): string {
  if (measure(text, font) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(text.slice(0, mid).trimEnd() + ' …', font) <= max) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + ' …';
}

const TITLE_FONT = '20px Arial';
const DESC_FONT = '14px Arial';

function Meter({
  label,
  value,
  minChars,
  maxChars,
  maxPx,
  font,
}: {
  label: string;
  value: string | null;
  minChars: number;
  maxChars: number;
  maxPx: number;
  font: string;
}) {
  const text = value?.trim() ?? '';
  const chars = text.length;
  const px = text ? Math.round(measure(text, font)) : 0;
  const tone: Tone = !text ? 'err' : chars >= minChars && chars <= maxChars && px <= maxPx ? 'ok' : 'warn';
  const fill: Record<Tone, string> = {
    ok: 'bg-ok-solid',
    warn: 'bg-warn-solid',
    err: 'bg-err-solid',
    info: 'bg-info-solid',
    crit: 'bg-crit-solid',
    mute: 'bg-mute-solid',
    accent: 'bg-accent',
  };
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="font-medium text-fg">{label}</span>
        <span className={clsx('tnum', TEXT_TONE[tone])}>
          {text ? `${fmtNum(chars)} Zeichen · ${fmtNum(px)} px von ${fmtNum(maxPx)}` : 'fehlt'}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div className={clsx('h-full rounded-full', fill[tone])} style={{ width: `${Math.min(100, (px / maxPx) * 100)}%` }} />
      </div>
      <p className="mt-1 text-2xs text-fg-3">
        Ziel: {minChars}–{maxChars} Zeichen, höchstens {fmtNum(maxPx)} px
      </p>
    </div>
  );
}

function SerpTab({ r }: { r: UrlRecord }) {
  if (r.kind !== 'html') return <p className="p-4 text-xs text-fg-3">Die Snippet-Vorschau gibt es nur für HTML-Seiten.</p>;
  const host = hostOf(r.url);
  let crumbs = '';
  try {
    const u = new URL(r.url);
    crumbs = u.pathname.split('/').filter(Boolean).map(decodeURIComponent).join(' › ');
  } catch {
    /* ignorieren */
  }
  const title = r.title?.trim() || r.h1[0]?.trim() || host;
  const desc = r.metaDescription?.trim() || '';

  return (
    <div className="flex flex-wrap gap-8 p-4">
      <div className="max-w-[600px] min-w-[280px] flex-1" style={{ fontFamily: 'Arial, sans-serif' }}>
        <div className="flex items-center gap-3">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface-3 text-xs text-fg-3">
            {host.replace(/^www\./, '').charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-sm text-serp-url">{host.replace(/^www\./, '')}</div>
            <div className="truncate text-xs text-serp-url">
              {r.url.startsWith('https://') ? 'https://' : 'http://'}
              {host}
              {crumbs && <span className="text-serp-desc"> › {crumbs}</span>}
            </div>
          </div>
        </div>
        <div className="mt-2 text-serp-title" style={{ fontSize: 20, lineHeight: '26px' }}>
          {truncatePx(title, 580, TITLE_FONT)}
        </div>
        <div className="mt-1 text-serp-desc" style={{ fontSize: 14, lineHeight: '22px' }}>
          {desc ? truncatePx(desc, 920, DESC_FONT) : <span className="italic">Keine Meta Description – Google wählt einen Textauszug.</span>}
        </div>
      </div>
      <div className="flex w-[300px] shrink-0 flex-col gap-5">
        <Meter label="Title" value={r.title} minChars={30} maxChars={60} maxPx={580} font={TITLE_FONT} />
        <Meter label="Meta Description" value={r.metaDescription} minChars={70} maxChars={155} maxPx={920} font={DESC_FONT} />
      </div>
    </div>
  );
}

// ─────────────────────────────────── Weitere Tabs ──────────────────────────────

function HeadersTab({ headers }: { headers: Record<string, string> }) {
  const entries = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return <p className="p-4 text-xs text-fg-3">Keine Header erfasst.</p>;
  return (
    <dl className="grid grid-cols-[minmax(140px,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1 p-4 font-mono text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-2">{k}</dt>
          <dd className="break-all text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function RedirectTab({ d }: { d: UrlDetail }) {
  const hops = d.redirectChain;
  return (
    <ol className="flex max-w-3xl flex-col items-start p-4">
      {hops.map((h, i) => {
        const last = i === hops.length - 1;
        return (
          <li key={i} className="flex w-full flex-col items-start">
            <div
              className={clsx(
                'flex w-full items-center gap-3 rounded-md border px-3 py-2 text-xs',
                last ? 'border-line-strong bg-surface-2 font-medium' : 'border-line',
              )}
            >
              <span className="w-5 shrink-0 text-fg-3 tnum">{i + 1}.</span>
              <span className="min-w-0 flex-1 truncate text-fg" title={h.url}>
                {h.url}
              </span>
              {last && <span className="shrink-0 text-2xs text-fg-3">Endziel</span>}
              <StatusBadge status={h.status} />
            </div>
            {!last && <ArrowDown size={14} strokeWidth={1.75} className="my-1 ml-4 text-fg-3" />}
          </li>
        );
      })}
    </ol>
  );
}

function StructuredTab({ d }: { d: UrlDetail }) {
  const r = d.record;
  return (
    <div className="flex flex-col gap-3 p-4">
      {r.structuredTypes.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {r.structuredTypes.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      )}
      {d.jsonLd.map((raw, i) => {
        let pretty: string | null = null;
        try {
          pretty = JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          pretty = null;
        }
        return (
          <div key={i} className="overflow-hidden rounded-md border border-line">
            <div className="flex h-7 items-center justify-between border-b border-line bg-surface-2 px-3 text-2xs text-fg-2">
              <span>JSON-LD-Block {i + 1}</span>
              {pretty === null && <Badge tone="err">Nicht parsebar</Badge>}
            </div>
            <pre className="max-h-80 overflow-auto bg-surface-2 p-3 font-mono text-xs leading-relaxed text-fg">
              {pretty ?? raw}
            </pre>
          </div>
        );
      })}
      {!d.jsonLd.length && <p className="text-xs text-fg-3">Die Typen stammen aus Microdata; JSON-LD-Blöcke gibt es nicht.</p>}
    </div>
  );
}

function HreflangTab({ r, ctx }: { r: UrlRecord; ctx: Ctx }) {
  return (
    <div className="p-4">
      <div className="overflow-hidden rounded-md border border-line">
        <div className="grid h-7 grid-cols-[110px_minmax(0,1fr)_80px_100px] items-center gap-3 border-b border-line bg-surface-2 px-3 text-2xs font-medium text-fg-2">
          <span>Sprache</span>
          <span>URL</span>
          <span>Status</span>
          <span>Rückverweis</span>
        </div>
        {r.hreflang.map((h, i) => {
          const t = ctx.byUrl.get(h.url);
          const self = h.url === r.url;
          const back = self ? null : t && isHtmlOk(t) ? t.hreflang.some((b) => b.url === r.url) : undefined;
          return (
            <div
              key={i}
              className="grid h-8 grid-cols-[110px_minmax(0,1fr)_80px_100px] items-center gap-3 border-b border-line px-3 text-xs last:border-b-0"
            >
              <span className="truncate font-medium">{h.lang}</span>
              <span className="flex min-w-0 items-center gap-2">
                {t ? <LinkUrl link={t} /> : <span className="truncate text-fg" title={h.url}>{h.url}</span>}
                {self && <Badge>Self</Badge>}
              </span>
              <span>{t ? <StatusBadge status={t.status} blocked={t.blocked} /> : <Empty />}</span>
              <span>
                {back === null || back === undefined ? (
                  <Empty />
                ) : back ? (
                  <span className="text-ok">Ja</span>
                ) : (
                  <span className="text-warn">Nein</span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────── Panel ─────────────────────────────────────

function Skeleton() {
  return (
    <div className="grid animate-pulse grid-cols-1 gap-x-10 gap-y-6 p-4 @3xl:grid-cols-2">
      {[0, 1].map((g) => (
        <div key={g} className="flex flex-col gap-2.5">
          <div className="h-2.5 w-20 rounded-sm bg-surface-3" />
          {[70, 45, 85, 55, 60].map((w, i) => (
            <div key={i} className="flex gap-3">
              <div className="h-3 w-28 rounded-sm bg-surface-3" />
              <div className="h-3 rounded-sm bg-surface-3" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function DetailPanel({ id }: { id: number }) {
  const height = useStore((s) => s.panelHeight);
  const status = useStore((s) => s.status);
  const { ctx } = useDerived();
  const row = getRow(id);
  const [tab, setTab] = useState<TabId>('details');
  const [detail, setDetail] = useState<UrlDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    api
      .detail(id)
      .then((d) => alive && setDetail(d))
      .catch((e: unknown) => {
        if (!alive) return;
        setDetail(null);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [id, reload]);

  const d = detail && detail.record.id === id ? detail : null;
  const rec = d?.record ?? row;
  const images = useMemo(() => d?.outlinks.filter((l) => l.type === 'img') ?? [], [d]);

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: 'details', label: 'Details' },
    { id: 'inlinks', label: 'Inlinks', count: d?.inlinksTotal ?? rec?.inlinks },
    { id: 'outlinks', label: 'Outlinks', count: d?.outlinksTotal },
    { id: 'images', label: 'Bilder', count: d ? images.length : undefined },
    { id: 'serp', label: 'SERP-Snippet' },
    { id: 'headers', label: 'HTTP-Header', count: d ? Object.keys(d.headers).length : undefined },
  ];
  if (d?.redirectChain.length) tabs.push({ id: 'redirect', label: 'Weiterleitung', count: d.redirectChain.length });
  if (d && (d.jsonLd.length || d.record.structuredTypes.length))
    tabs.push({ id: 'structured', label: 'Strukturierte Daten', count: d.record.structuredTypes.length });
  if (rec?.hreflang.length) tabs.push({ id: 'hreflang', label: 'Hreflang', count: rec.hreflang.length });
  const activeTab = tabs.some((t) => t.id === tab) || !d ? tab : 'details';

  const onTab = (t: TabId) => {
    setTab(t);
    if (status === 'running') setReload((n) => n + 1);
  };

  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = height;
    const parentH = panelRef.current?.parentElement?.clientHeight ?? 800;
    const move = (ev: PointerEvent) =>
      setPanelHeight(Math.min(parentH * 0.7, Math.max(160, h0 - (ev.clientY - y0))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    document.body.style.cursor = 'row-resize';
  };

  const url = rec?.url ?? '';
  const copy = () => {
    void copyText(url)?.then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  let body: ReactNode;
  if (error && !d) {
    body = (
      <p className="p-4 text-xs text-fg-2">
        Details konnten nicht geladen werden <span className="text-fg-3">({error})</span>.
      </p>
    );
  } else if (!d) {
    body = <Skeleton />;
  } else {
    switch (activeTab) {
      case 'details':
        body = <DetailsTab d={d} />;
        break;
      case 'inlinks':
        body = <LinkTable links={d.inlinks} total={d.inlinksTotal} cols={LINK_COLS} emptyText="Keine Inlinks gefunden." />;
        break;
      case 'outlinks':
        body = <LinkTable links={d.outlinks} total={d.outlinksTotal} cols={LINK_COLS} emptyText="Keine Outlinks gefunden." />;
        break;
      case 'images':
        body = <LinkTable links={images} total={images.length} cols={IMAGE_COLS} emptyText="Diese Seite bindet keine Bilder ein." />;
        break;
      case 'serp':
        body = d.record.v === 0 ? <NotFetched /> : <SerpTab r={d.record} />;
        break;
      case 'headers':
        body = d.record.v === 0 ? <NotFetched /> : <HeadersTab headers={d.headers} />;
        break;
      case 'redirect':
        body = <RedirectTab d={d} />;
        break;
      case 'structured':
        body = <StructuredTab d={d} />;
        break;
      case 'hreflang':
        body = <HreflangTab r={d.record} ctx={ctx} />;
        break;
    }
  }
  const fillsHeight = activeTab === 'inlinks' || activeTab === 'outlinks' || activeTab === 'images';

  return (
    <div
      ref={panelRef}
      className="relative flex shrink-0 flex-col border-t border-line bg-surface"
      style={{ height }}
      aria-label="Details zur URL"
    >
      <div
        onPointerDown={startResize}
        className="group/rz absolute inset-x-0 -top-1 z-10 flex h-2 cursor-row-resize items-center"
        aria-hidden
      >
        <div className="h-0.5 w-full bg-transparent transition-colors duration-150 group-hover/rz:bg-accent" />
      </div>

      <div className="flex h-10 shrink-0 items-center gap-2 pr-1.5 pl-4">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg" title={url}>
          {url}
        </span>
        {rec && <StatusBadge status={rec.status} blocked={rec.blocked} />}
        <div className="flex items-center">
          <IconButton icon={copied ? Check : Copy} label={copied ? 'Kopiert' : 'URL kopieren'} onClick={copy} />
          <IconButton
            icon={ExternalLink}
            label="In neuem Tab öffnen"
            onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
          />
          <IconButton icon={X} label="Schließen (Esc)" onClick={() => select(null)} />
        </div>
      </div>

      <div role="tablist" className="flex shrink-0 gap-4 overflow-x-auto border-b border-line px-4">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            onClick={() => onTab(t.id)}
            className={clsx(
              'relative flex h-9 shrink-0 items-center gap-1.5 text-sm whitespace-nowrap transition-colors duration-150',
              activeTab === t.id ? 'font-medium text-fg' : 'text-fg-2 hover:text-fg',
            )}
          >
            {t.label}
            {t.count !== undefined && <span className="text-2xs font-normal text-fg-3 tnum">{fmtNum(t.count)}</span>}
            {activeTab === t.id && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-accent" />}
          </button>
        ))}
      </div>

      <div className={clsx('@container min-h-0 flex-1', fillsHeight && d ? 'overflow-hidden' : 'overflow-auto')}>{body}</div>
    </div>
  );
}
