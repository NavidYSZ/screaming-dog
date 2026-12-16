import { useMemo, type ReactNode } from 'react';
import clsx from 'clsx';
import { ChevronRight, CircleCheck } from 'lucide-react';
import type { IndexabilityReason, Kind } from '../../../shared/types.ts';
import { KIND_LABEL, REASON_LABEL } from '../lib/columns.tsx';
import { useDerived, type Ctx } from '../lib/derive.ts';
import { fmtDateTime, fmtDuration, fmtNum, fmtPct, hostOf, pathOf } from '../lib/format.ts';
import { goTo, setView, useStore, type AreaId } from '../lib/store.ts';
import { DOT_TONE, IC, SevIcon, type Tone } from './ui.tsx';

// ─────────────────────────────────── Kennzahlen ─────────────────────────────────

const DEPTH_MAX = 10;
const RT_BUCKETS: { label: string; max: number; fill: string }[] = [
  { label: '< 200 ms', max: 200, fill: 'bg-ok-solid' },
  { label: '200–500', max: 500, fill: 'bg-ok-solid' },
  { label: '500–1000', max: 1000, fill: 'bg-warn-solid' },
  { label: '1–2 s', max: 2000, fill: 'bg-warn-solid' },
  { label: '> 2 s', max: Infinity, fill: 'bg-err-solid' },
];
const REASON_ORDER: IndexabilityReason[] = [
  'ok',
  'canonicalised',
  'noindex',
  'redirect',
  'client-error',
  'server-error',
  'blocked',
  'no-response',
];
const REASON_FILL: Record<IndexabilityReason, string> = {
  ok: 'bg-ok-solid',
  canonicalised: 'bg-info-solid',
  noindex: 'bg-warn-solid',
  redirect: 'bg-mute-solid',
  'client-error': 'bg-err-solid',
  'server-error': 'bg-crit-solid',
  blocked: 'bg-mute',
  'no-response': 'bg-mute',
};

function compute(ctx: Ctx) {
  const st = { s2: 0, s3: 0, s4: 0, s5: 0, none: 0, blocked: 0 };
  let internal = 0;
  let html = 0;
  let htmlOk = 0;
  let indexable = 0;
  let rtSum = 0;
  let rtN = 0;
  const depth = new Array<number>(DEPTH_MAX + 1).fill(0);
  const rt = RT_BUCKETS.map(() => 0);
  const reasons = new Map<IndexabilityReason, number>();
  const kinds = new Map<Kind, number>();
  const dirs = new Map<string, number>();

  for (const r of ctx.rows) {
    if (r.status === 0) {
      if (r.blocked) st.blocked++;
      else st.none++;
    } else if (r.status < 300) st.s2++;
    else if (r.status < 400) st.s3++;
    else if (r.status < 500) st.s4++;
    else st.s5++;
    kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    if (r.scope !== 'internal') continue;
    internal++;
    if (r.kind !== 'html') continue;
    html++;
    if (r.status === 200) htmlOk++;
    if (r.indexable) indexable++;
    reasons.set(r.indexabilityReason, (reasons.get(r.indexabilityReason) ?? 0) + 1);
    if (r.depth !== null) depth[Math.min(DEPTH_MAX, r.depth)]++;
    if (r.status > 0 && r.responseTime > 0) {
      rtSum += r.responseTime;
      rtN++;
      rt[RT_BUCKETS.findIndex((b) => r.responseTime < b.max)]++;
    }
    // Erstes Pfadsegment nur, wenn danach noch ein „/“ folgt (sonst Datei im Wurzelverzeichnis)
    const segs = pathOf(r.url).split('/');
    const dir = segs.length > 2 ? `/${decodeSafe(segs[1])}/` : '/';
    dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
  }

  return {
    total: ctx.rows.length,
    internal,
    external: ctx.rows.length - internal,
    html,
    htmlOk,
    indexable,
    avgRt: rtN ? Math.round(rtSum / rtN) : 0,
    st,
    depth,
    rt,
    reasons,
    kinds: [...kinds].sort((a, b) => b[1] - a[1]),
    dirs: [...dirs].sort((a, b) => b[1] - a[1]).slice(0, 8),
  };
}

function decodeSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ─────────────────────────────────── Bausteine ──────────────────────────────────

function Card({ title, children, className, footer }: { title: string; children: ReactNode; className?: string; footer?: ReactNode }) {
  return (
    <section className={clsx('flex min-w-0 flex-col rounded-lg border border-line bg-surface shadow-card', className)}>
      <h3 className="px-4 pt-3.5 pb-3 text-sm font-semibold text-fg">{title}</h3>
      <div className="min-w-0 flex-1 px-4 pb-4">{children}</div>
      {footer}
    </section>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  onClick,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: 'err';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-col items-start rounded-lg border border-line bg-surface px-4 py-3.5 text-left shadow-card transition-colors duration-150 hover:border-line-strong hover:bg-surface-2"
    >
      <span className="text-xs text-fg-2">{label}</span>
      <span className={clsx('mt-1 text-2xl font-semibold tnum', tone === 'err' ? 'text-err' : 'text-fg')}>{value}</span>
      <span className="mt-0.5 w-full truncate text-2xs text-fg-3">{sub}</span>
    </button>
  );
}

function ColumnChart({ bars }: { bars: { label: string; value: number; fill: string }[] }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <div className="flex h-44 items-stretch gap-1.5">
      {bars.map((b) => (
        <div key={b.label} className="flex min-w-0 flex-1 flex-col items-center" title={`${b.label}: ${fmtNum(b.value)}`}>
          <div className="flex w-full flex-1 flex-col items-center justify-end">
            <span className="mb-1 text-2xs text-fg-2 tnum">{b.value ? fmtNum(b.value) : ''}</span>
            <div
              className={clsx('w-full max-w-9 rounded-t-sm', b.value ? b.fill : 'bg-surface-3')}
              style={{ height: b.value ? `${Math.max(2, (b.value / max) * 100)}%` : 2 }}
            />
          </div>
          <span className="mt-1.5 w-full truncate text-center text-2xs text-fg-3">{b.label}</span>
        </div>
      ))}
    </div>
  );
}

function BarList({ items, empty }: { items: { label: string; value: number }[]; empty: string }) {
  if (!items.length) return <p className="text-xs text-fg-3">{empty}</p>;
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="flex flex-col gap-1">
      {items.map((it) => (
        <li key={it.label} className="relative flex h-7 items-center gap-3 px-2 text-xs">
          <span className="absolute inset-y-0 left-0 rounded-sm bg-accent-soft" style={{ width: `${(it.value / max) * 100}%` }} />
          <span className="relative min-w-0 flex-1 truncate text-fg" title={it.label}>
            {it.label}
          </span>
          <span className="relative shrink-0 text-fg-2 tnum">{fmtNum(it.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const DONUT_STROKE: Record<Tone, string> = {
  ok: 'stroke-ok-solid',
  info: 'stroke-info-solid',
  warn: 'stroke-warn-solid',
  err: 'stroke-err-solid',
  crit: 'stroke-crit-solid',
  mute: 'stroke-mute-solid',
  accent: 'stroke-accent',
};

function StatusCard({ st, total }: { st: ReturnType<typeof compute>['st']; total: number }) {
  const segs: { label: string; value: number; tone: Tone; go: () => void }[] = [
    { label: 'Erfolg (2xx)', value: st.s2, tone: 'ok', go: () => goTo('response', '2xx') },
    { label: 'Weiterleitung (3xx)', value: st.s3, tone: 'info', go: () => goTo('response', '3xx') },
    { label: 'Client-Fehler (4xx)', value: st.s4, tone: 'err', go: () => goTo('response', '4xx') },
    { label: 'Server-Fehler (5xx)', value: st.s5, tone: 'crit', go: () => goTo('response', '5xx') },
    {
      label: 'Blockiert / keine Antwort',
      value: st.blocked + st.none,
      tone: 'mute',
      go: () => goTo('response', st.none >= st.blocked ? 'no-response' : 'blocked'),
    },
  ];
  const R = 46;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <Card title="Statuscodes">
      <div className="flex flex-wrap items-center justify-center gap-6">
        <svg viewBox="0 0 120 120" className="size-36 shrink-0" role="img" aria-label="Verteilung der Statuscodes">
          <g transform="rotate(-90 60 60)">
          <circle cx="60" cy="60" r={R} fill="none" strokeWidth="14" className="stroke-surface-3" />
          {total > 0 &&
            segs.map((s) => {
              if (!s.value) return null;
              const len = (s.value / total) * C;
              const el = (
                <circle
                  key={s.label}
                  cx="60"
                  cy="60"
                  r={R}
                  fill="none"
                  strokeWidth="14"
                  strokeDasharray={`${len} ${C - len}`}
                  strokeDashoffset={-offset}
                  className={DONUT_STROKE[s.tone]}
                />
              );
              offset += len;
              return el;
            })}
          </g>
          <text x="60" y="60" textAnchor="middle" className="fill-fg text-lg font-semibold tnum">
            {fmtNum(total)}
          </text>
          <text x="60" y="75" textAnchor="middle" className="fill-fg-3 text-2xs">
            URLs
          </text>
        </svg>
        <ul className="flex min-w-[220px] flex-1 flex-col">
          {segs.map((s) => (
            <li key={s.label}>
              <button
                type="button"
                onClick={s.go}
                className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-xs transition-colors duration-150 hover:bg-surface-3"
              >
                <span className={clsx('size-2 shrink-0 rounded-full', DOT_TONE[s.tone])} />
                <span className="min-w-0 flex-1 truncate text-fg">{s.label}</span>
                <span className="text-fg tnum">{fmtNum(s.value)}</span>
                <span className="w-12 text-right text-fg-3 tnum">{fmtPct(s.value, total)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function TopIssues() {
  const { issues } = useDerived();
  const top = issues.slice(0, 8);
  return (
    <Card
      title="Top-Issues"
      footer={
        issues.length > 0 && (
          <button
            type="button"
            onClick={() => setView('issues')}
            className="flex h-10 items-center justify-between rounded-b-lg border-t border-line px-4 text-xs font-medium text-fg-2 transition-colors duration-150 hover:bg-surface-2 hover:text-fg"
          >
            Alle Issues anzeigen
            <ChevronRight {...IC} />
          </button>
        )
      }
    >
      {top.length ? (
        <ul className="-mx-2 flex flex-col">
          {top.map((i) => (
            <li key={`${i.area.id}:${i.filter.id}`}>
              <button
                type="button"
                onClick={() => goTo(i.area.id, i.filter.id)}
                className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-xs transition-colors duration-150 hover:bg-surface-3"
              >
                <SevIcon severity={i.severity} />
                <span className="min-w-0 truncate text-fg">{i.filter.issue ?? i.filter.label}</span>
                <span className="min-w-0 flex-1 truncate text-fg-3">{i.area.label}</span>
                <span className="font-medium text-fg tnum">{fmtNum(i.count)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 text-center">
          <span className="inline-flex size-9 items-center justify-center rounded-full bg-ok-soft text-ok">
            <CircleCheck size={18} strokeWidth={1.75} />
          </span>
          <p className="text-sm font-medium text-fg">Keine Probleme gefunden</p>
        </div>
      )}
    </Card>
  );
}

// ─────────────────────────────────── Ansicht ────────────────────────────────────

export function Dashboard() {
  const d = useDerived();
  const stats = useStore((s) => s.stats);
  const cfg = useStore((s) => s.serverConfig);
  const m = useMemo(() => compute(d.ctx), [d]);

  const startUrl = cfg?.mode === 'list' ? cfg.listUrls[0] : cfg?.startUrl;
  const firstInternal = d.ctx.rows.find((r) => r.scope === 'internal');
  const host = startUrl ? hostOf(startUrl) : firstInternal ? hostOf(firstInternal.url) : 'Crawl';
  const errors = m.st.s4 + m.st.s5 + m.st.none;
  const errGo = () =>
    goTo('response', m.st.s4 ? '4xx' : m.st.s5 ? '5xx' : m.st.none ? 'no-response' : 'all');

  const meta = [
    stats.startedAt ? `Gestartet ${fmtDateTime(stats.startedAt)}` : null,
    `${fmtNum(m.total)} URLs`,
    `Dauer ${fmtDuration(stats.elapsedMs)}`,
    cfg?.mode === 'list' ? 'Listen-Modus' : null,
  ].filter(Boolean);

  const reasonItems = REASON_ORDER.map((r) => ({ reason: r, value: m.reasons.get(r) ?? 0 })).filter((x) => x.value);
  const htmlArea: AreaId = 'internal';

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-6">
        <header>
          <h1 className="truncate text-xl font-semibold text-fg">{host}</h1>
          <p className="mt-0.5 text-xs text-fg-3 tnum">{meta.join(' · ')}</p>
        </header>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
          <Kpi
            label="URLs gesamt"
            value={fmtNum(m.total)}
            sub={`${fmtNum(m.internal)} intern · ${fmtNum(m.external)} extern`}
            onClick={() => goTo('response')}
          />
          <Kpi
            label="Interne HTML-Seiten"
            value={fmtNum(m.html)}
            sub={`${fmtNum(m.htmlOk)} mit Status 200`}
            onClick={() => goTo(htmlArea, 'html')}
          />
          <Kpi
            label="Indexierbar"
            value={fmtPct(m.indexable, m.html)}
            sub={`${fmtNum(m.indexable)} von ${fmtNum(m.html)} Seiten`}
            onClick={() => goTo(htmlArea, 'html', { col: 'indexability', dir: 'desc' })}
          />
          <Kpi
            label="Fehler"
            value={fmtNum(errors)}
            sub={
              errors
                ? [
                    m.st.s4 && `${fmtNum(m.st.s4)} × 4xx`,
                    m.st.s5 && `${fmtNum(m.st.s5)} × 5xx`,
                    m.st.none && `${fmtNum(m.st.none)} ohne Antwort`,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : '4xx, 5xx, keine Antwort'
            }
            tone={errors > 0 ? 'err' : undefined}
            onClick={errGo}
          />
          <Kpi
            label="Weiterleitungen"
            value={fmtNum(m.st.s3)}
            sub={`${fmtNum(d.counts.get('response:chain') ?? 0)} in Ketten`}
            onClick={() => goTo('response', '3xx')}
          />
          <Kpi
            label="Ø Antwortzeit"
            value={m.avgRt ? `${fmtNum(m.avgRt)} ms` : '–'}
            sub="Interne HTML-Seiten"
            onClick={() => goTo(htmlArea, 'html', { col: 'responseTime', dir: 'desc' })}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <StatusCard st={m.st} total={m.total} />
          <TopIssues />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
          <Card title="Klicktiefe">
            <ColumnChart
              bars={m.depth.map((v, i) => ({
                label: i === DEPTH_MAX ? `${DEPTH_MAX}+` : String(i),
                value: v,
                fill: 'bg-accent',
              }))}
            />
          </Card>
          <Card title="Antwortzeiten">
            <ColumnChart bars={RT_BUCKETS.map((b, i) => ({ label: b.label, value: m.rt[i], fill: b.fill }))} />
          </Card>
          <Card title="Indexierbarkeit" className="lg:col-span-2 xl:col-span-1">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-3">
              {reasonItems.map((x) => (
                <div
                  key={x.reason}
                  className={clsx('h-full', REASON_FILL[x.reason])}
                  style={{ width: `${(x.value / Math.max(1, m.html)) * 100}%` }}
                  title={`${REASON_LABEL[x.reason]}: ${fmtNum(x.value)}`}
                />
              ))}
            </div>
            <ul className="mt-4 flex flex-col gap-1.5">
              {reasonItems.length ? (
                reasonItems.map((x) => (
                  <li key={x.reason} className="flex items-center gap-2.5 text-xs">
                    <span className={clsx('size-2 shrink-0 rounded-full', REASON_FILL[x.reason])} />
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {x.reason === 'ok' ? 'Indexierbar' : `Nicht indexierbar · ${REASON_LABEL[x.reason]}`}
                    </span>
                    <span className="text-fg tnum">{fmtNum(x.value)}</span>
                    <span className="w-12 text-right text-fg-3 tnum">{fmtPct(x.value, m.html)}</span>
                  </li>
                ))
              ) : (
                <li className="text-xs text-fg-3">Noch keine HTML-Seiten gecrawlt.</li>
              )}
            </ul>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card title="Inhaltstypen">
            <BarList items={m.kinds.map(([k, v]) => ({ label: KIND_LABEL[k], value: v }))} empty="Noch keine URLs." />
          </Card>
          <Card title="Verzeichnisse">
            <BarList items={m.dirs.map(([k, v]) => ({ label: k, value: v }))} empty="Noch keine internen HTML-Seiten." />
          </Card>
        </div>
      </div>
    </div>
  );
}
