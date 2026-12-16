import type { UrlRecord } from '../../../shared/types.ts';
import { LINKS_CSV_URL } from './api.ts';
import { COLUMNS } from './columns.tsx';
import type { Ctx, IssueHit } from './derive.ts';
import { hostOf } from './format.ts';
import { SEVERITY_LABEL } from './registry.ts';

function csvCell(v: string | number): string {
  const s = String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: (string | number)[][]): string {
  // BOM, damit Excel (DE) UTF-8 erkennt
  return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

function download(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const stamp = () => new Date().toISOString().slice(0, 10);

function siteSlug(ctx: Ctx): string {
  const first = ctx.rows.find((r) => r.scope === 'internal');
  return first ? slug(hostOf(first.url)) : 'crawl';
}

export function exportView(rows: UrlRecord[], columnIds: string[], ctx: Ctx, name: string) {
  const cols = columnIds.map((id) => COLUMNS[id]).filter(Boolean);
  const data: (string | number)[][] = [cols.map((c) => c.label)];
  for (const r of rows) data.push(cols.map((c) => c.csv(r, ctx)));
  download(toCsv(data), `${siteSlug(ctx)}-${slug(name)}-${stamp()}.csv`, 'text/csv;charset=utf-8');
}

export function exportLinks() {
  const a = document.createElement('a');
  a.href = LINKS_CSV_URL;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function exportSitemap(ctx: Ctx): number {
  const urls = ctx.rows.filter(
    (r) => r.scope === 'internal' && r.kind === 'html' && r.status === 200 && r.indexable,
  );
  const body = urls.map((r) => `  <url>\n    <loc>${xmlEscape(r.url)}</loc>\n  </url>`).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  download(xml, `${siteSlug(ctx)}-sitemap.xml`, 'application/xml');
  return urls.length;
}

export function exportIssues(issues: IssueHit[], ctx: Ctx) {
  const data: (string | number)[][] = [
    ['Schweregrad', 'Issue', 'Bereich', 'Anzahl', 'Basis', 'Anteil %', 'Beschreibung', 'Lösung'],
  ];
  for (const i of issues) {
    data.push([
      SEVERITY_LABEL[i.severity].one,
      i.filter.issue ?? i.filter.label,
      i.area.label,
      i.count,
      i.base,
      i.base ? (Math.round((i.count / i.base) * 1000) / 10).toString().replace('.', ',') : '0',
      i.filter.description ?? '',
      i.filter.fix ?? '',
    ]);
  }
  download(toCsv(data), `${siteSlug(ctx)}-issues-${stamp()}.csv`, 'text/csv;charset=utf-8');
}
