import type { ReactNode } from 'react';
import clsx from 'clsx';
import type { IndexabilityReason, Kind, UrlRecord } from '../../../shared/types.ts';
import { Badge, Dot, Empty, StatusBadge } from '../components/ui.tsx';
import type { Ctx } from './derive.ts';
import { fmtBytes, fmtNum, splitUrl } from './format.ts';

export interface ColumnDef {
  id: string;
  label: string;
  width: number;
  align?: 'right';
  render: (r: UrlRecord, ctx: Ctx) => ReactNode;
  /** Sortierwert; null/'' landen immer am Ende. */
  sort: (r: UrlRecord, ctx: Ctx) => number | string | null;
  csv: (r: UrlRecord, ctx: Ctx) => string | number;
  /** Vollen Wert als Tooltip zeigen (abgeschnittene Texte). */
  tip?: boolean;
}

export const KIND_LABEL: Record<Kind, string> = {
  html: 'HTML',
  image: 'Bild',
  css: 'CSS',
  js: 'JavaScript',
  pdf: 'PDF',
  other: 'Sonstige',
};

export const REASON_LABEL: Record<IndexabilityReason, string> = {
  ok: 'Indexierbar',
  blocked: 'Blockiert',
  'no-response': 'Keine Antwort',
  redirect: 'Weiterleitung',
  'client-error': 'Client-Fehler',
  'server-error': 'Server-Fehler',
  noindex: 'Noindex',
  canonicalised: 'Kanonisiert',
};

// ─────────────────────────────────── Bausteine ──────────────────────────────────

export function UrlText({ url, scope }: { url: string; scope: UrlRecord['scope'] }) {
  if (scope === 'external') return <span className="truncate text-fg">{url}</span>;
  const [host, path] = splitUrl(url);
  return (
    <span className="truncate">
      <span className="text-fg-3">{host}</span>
      <span className="text-fg">{path}</span>
    </span>
  );
}

export function Indexability({ r }: { r: Pick<UrlRecord, 'indexable' | 'indexabilityReason'> }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Dot tone={r.indexable ? 'ok' : 'mute'} />
      <span className="truncate">
        {r.indexable ? (
          'Indexierbar'
        ) : (
          <>
            Nicht indexierbar
            {r.indexabilityReason !== 'ok' && (
              <span className="text-fg-3"> · {REASON_LABEL[r.indexabilityReason]}</span>
            )}
          </>
        )}
      </span>
    </span>
  );
}

const text = (v: string | null | undefined) =>
  v ? <span className="truncate">{v}</span> : <Empty />;

const num = (n: number | null) => (n === null ? <Empty /> : fmtNum(n));

/** Längenwert: außerhalb des Zielbereichs warn, 0 err. */
function lenCell(n: number, min: number, max: number) {
  return <span className={clsx(n === 0 ? 'text-err' : n < min || n > max ? 'text-warn' : '')}>{fmtNum(n)}</span>;
}

const yesNo = (b: boolean) => (b ? 'Ja' : 'Nein');
const tlen = (s: string | null | undefined) => (s ? s.trim().length : 0);

function canonicalType(r: UrlRecord): 'Self' | 'Kanonisiert' | 'Fehlt' {
  if (!r.canonical) return 'Fehlt';
  return r.canonical === r.url ? 'Self' : 'Kanonisiert';
}

const cleanType = (ct: string) => ct.split(';')[0].trim();

type Def = Omit<ColumnDef, 'id'>;

function strCol(label: string, width: number, get: (r: UrlRecord) => string | null | undefined): Def {
  return {
    label,
    width,
    tip: true,
    render: (r) => text(get(r)),
    sort: (r) => get(r)?.trim() || null,
    csv: (r) => get(r) ?? '',
  };
}

function numCol(label: string, width: number, get: (r: UrlRecord) => number | null): Def {
  return {
    label,
    width,
    align: 'right',
    render: (r) => num(get(r)),
    sort: (r) => get(r),
    csv: (r) => get(r) ?? '',
  };
}

function lenCol(label: string, width: number, get: (r: UrlRecord) => string | null | undefined, min: number, max: number): Def {
  return {
    label,
    width,
    align: 'right',
    render: (r) => lenCell(tlen(get(r)), min, max),
    sort: (r) => tlen(get(r)),
    csv: (r) => tlen(get(r)),
  };
}

function boolCol(label: string, width: number, get: (r: UrlRecord) => boolean, goodWhen: boolean): Def {
  return {
    label,
    width,
    render: (r) => {
      const v = get(r);
      return <span className={v === goodWhen ? 'text-fg' : 'text-warn'}>{yesNo(v)}</span>;
    },
    sort: (r) => (get(r) ? 1 : 0),
    csv: (r) => yesNo(get(r)),
  };
}

// ─────────────────────────────────── Spalten ────────────────────────────────────

const defs: Record<string, Def> = {
  url: {
    label: 'URL',
    width: 380,
    tip: true,
    render: (r) => <UrlText url={r.url} scope={r.scope} />,
    sort: (r) => r.url,
    csv: (r) => r.url,
  },
  status: {
    label: 'Status',
    width: 84,
    render: (r) => <StatusBadge status={r.status} blocked={r.blocked} />,
    sort: (r) => r.status,
    csv: (r) => r.status,
  },
  statusText: strCol('Statustext', 150, (r) => r.statusText),
  contentType: {
    label: 'Inhaltstyp',
    width: 160,
    tip: true,
    render: (r) => text(cleanType(r.contentType)),
    sort: (r) => cleanType(r.contentType) || null,
    csv: (r) => r.contentType,
  },
  indexability: {
    label: 'Indexierbarkeit',
    width: 210,
    render: (r) => <Indexability r={r} />,
    sort: (r) => (r.indexable ? 'a' : `b${REASON_LABEL[r.indexabilityReason]}`),
    csv: (r) => (r.indexable ? 'Indexierbar' : `Nicht indexierbar (${REASON_LABEL[r.indexabilityReason]})`),
  },
  title: strCol('Title', 280, (r) => r.title),
  titleLen: lenCol('Title-Länge', 96, (r) => r.title, 30, 60),
  desc: strCol('Meta Description', 320, (r) => r.metaDescription),
  descLen: lenCol('Description-Länge', 126, (r) => r.metaDescription, 70, 155),
  h1: strCol('H1', 240, (r) => r.h1[0]),
  h1Len: lenCol('H1-Länge', 84, (r) => r.h1[0], 1, 70),
  h1Second: strCol('Zweite H1', 200, (r) => r.h1[1]),
  h1Count: numCol('Anzahl H1', 86, (r) => r.h1Count),
  h2: strCol('H2', 240, (r) => r.h2[0]),
  h2Second: strCol('Zweite H2', 200, (r) => r.h2[1]),
  h2Count: numCol('Anzahl H2', 86, (r) => r.h2Count),
  canonical: strCol('Canonical', 300, (r) => r.canonical),
  canonicalType: {
    label: 'Canonical-Typ',
    width: 112,
    render: (r) => {
      const t = canonicalType(r);
      return <Badge tone={t === 'Self' ? 'ok' : t === 'Kanonisiert' ? 'info' : 'mute'}>{t}</Badge>;
    },
    sort: canonicalType,
    csv: canonicalType,
  },
  metaRobots: strCol('Meta Robots', 150, (r) => r.metaRobots),
  xRobots: strCol('X-Robots-Tag', 150, (r) => r.xRobotsTag),
  words: numCol('Wörter', 80, (r) => r.wordCount),
  size: {
    label: 'Größe',
    width: 90,
    align: 'right',
    render: (r) => (r.size ? fmtBytes(r.size) : <Empty />),
    sort: (r) => r.size || null,
    csv: (r) => r.size,
  },
  responseTime: {
    label: 'Antwortzeit',
    width: 100,
    align: 'right',
    render: (r) =>
      r.responseTime ? (
        <span className={r.responseTime > 3000 ? 'text-err' : r.responseTime > 1000 ? 'text-warn' : ''}>
          {fmtNum(r.responseTime)} ms
        </span>
      ) : (
        <Empty />
      ),
    sort: (r) => r.responseTime || null,
    csv: (r) => r.responseTime,
  },
  depth: numCol('Tiefe', 70, (r) => r.depth),
  inlinks: numCol('Inlinks', 80, (r) => r.inlinks),
  outlinks: numCol('Outlinks', 84, (r) => r.outlinks),
  externalOutlinks: numCol('Externe Outlinks', 120, (r) => r.externalOutlinks),
  scope: {
    label: 'Bereich',
    width: 90,
    render: (r) => (r.scope === 'internal' ? 'Intern' : 'Extern'),
    sort: (r) => r.scope,
    csv: (r) => (r.scope === 'internal' ? 'Intern' : 'Extern'),
  },
  redirectUrl: strCol('Weiterleitungsziel', 320, (r) => r.redirectUrl),
  urlLength: numCol('URL-Länge', 90, (r) => r.url.length),
  kind: {
    label: 'Typ',
    width: 100,
    render: (r) => KIND_LABEL[r.kind],
    sort: (r) => KIND_LABEL[r.kind],
    csv: (r) => KIND_LABEL[r.kind],
  },
  lang: strCol('Sprache', 90, (r) => r.lang),
  htmlLang: strCol('HTML-lang', 96, (r) => r.lang),
  hreflangLangs: strCol('Sprachen', 240, (r) => r.hreflang.map((h) => h.lang).join(', ')),
  hreflangCount: numCol('Anzahl', 80, (r) => r.hreflang.length),
  inSitemap: {
    label: 'In Sitemap',
    width: 96,
    render: (r) => <span className={r.inSitemap ? 'text-fg' : 'text-fg-2'}>{yesNo(r.inSitemap)}</span>,
    sort: (r) => (r.inSitemap ? 1 : 0),
    csv: (r) => yesNo(r.inSitemap),
  },
  structuredTypes: {
    label: 'Typen',
    width: 280,
    tip: true,
    render: (r) =>
      r.structuredTypes.length ? (
        <span className="flex min-w-0 gap-1 overflow-hidden">
          {r.structuredTypes.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </span>
      ) : (
        <Empty />
      ),
    sort: (r) => r.structuredTypes.join(', ') || null,
    csv: (r) => r.structuredTypes.join(', '),
  },
  structuredErrors: {
    label: 'Fehler',
    width: 76,
    align: 'right',
    render: (r) => <span className={r.structuredErrors ? 'text-err' : ''}>{fmtNum(r.structuredErrors)}</span>,
    sort: (r) => r.structuredErrors,
    csv: (r) => r.structuredErrors,
  },
  protocol: {
    label: 'Protokoll',
    width: 90,
    render: (r) =>
      r.url.startsWith('https://') ? 'HTTPS' : <span className="text-err">HTTP</span>,
    sort: (r) => (r.url.startsWith('https://') ? 'HTTPS' : 'HTTP'),
    csv: (r) => (r.url.startsWith('https://') ? 'HTTPS' : 'HTTP'),
  },
  mixedContent: boolCol('Mixed Content', 110, (r) => r.mixedContent, false),
  hsts: {
    label: 'HSTS',
    width: 70,
    render: (r) => (
      <span className={!r.hsts && r.kind === 'html' && r.status === 200 && r.url.startsWith('https://') ? 'text-warn' : ''}>
        {yesNo(r.hsts)}
      </span>
    ),
    sort: (r) => (r.hsts ? 1 : 0),
    csv: (r) => yesNo(r.hsts),
  },
  missingAlt: numCol('Ohne Alt-Text', 110, (r) => r.missingAltRefs),
};

export const COLUMNS: Record<string, ColumnDef> = Object.fromEntries(
  Object.entries(defs).map(([id, d]) => [id, { id, ...d }]),
);
