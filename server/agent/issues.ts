/**
 * Die Issue-Definitionen der Oberfläche (web/src/lib/registry.ts) als SQL.
 *
 * Jede Bedingung entspricht 1:1 dem Prädikat der Registry und läuft auf den Sichten, die
 * tools.ts je Lese-Verbindung anlegt: `crawled_urls` (fertige URLs, mit berechneter Spalte
 * `path` = Pfad ohne Query) und `pages` (interne HTML-Seiten mit Status 200 = `isHtmlOk`).
 * Dazu gibt es auf jeder Verbindung `REGEXP` (JavaScript-Regex) und ein Unicode-fähiges `lower()`,
 * damit die Bedingungen genauso urteilen wie die Oberfläche.
 *
 * Hinweise zur Abbildung:
 * - Title, Description und Überschriften speichert der Parser bereits getrimmt und mit einfachen
 *   Leerzeichen, deshalb entspricht `len(x)` der Registry `length(x)` (SQLite zählt Zeichen,
 *   JavaScript UTF-16-Einheiten – bei Emojis kann das um 1 abweichen).
 * - Duplikate zählen nur unter indexierbaren Seiten (`isDupCandidate`).
 * - Ziel-Lookups (`ctx.byUrl`) gehen über alle fertigen URLs (`crawled_urls`).
 * - Bedingungen sind unkorreliert oder nutzen nur unqualifizierte Spalten der äußeren Zeile,
 *   damit `SELECT … FROM <from> [alias] WHERE <where>` auch mit Alias funktioniert.
 */

export type IssueSeverity = 'error' | 'warning' | 'notice';
export const SEVERITY_ORDER: Record<IssueSeverity, number> = { error: 0, warning: 1, notice: 2 };

export interface IssueFilter {
  id: string;
  severity: IssueSeverity;
  /** Eigenständiges Label wie in der Registry (`issue`). */
  label: string;
  cond: string;
}

export interface IssueArea {
  id: string;
  from: 'pages' | 'crawled_urls';
  /** Basis des Bereichs innerhalb von `from`; null = alle Zeilen von `from`. */
  base: string | null;
  /** Issues nur auswerten, wenn eine Sitemap gefunden wurde (`ctx.hasSitemap`). */
  needsSitemap?: boolean;
  filters: IssueFilter[];
}

/** Erste H1 bzw. H2 (die Spalten halten die ersten zwei als JSON-Liste). */
const H1 = `json_extract(h1, '$[0]')`;
const NO_RESPONSE = `(status = 0 AND blocked = 0)`;
const REDIRECT = `status BETWEEN 300 AND 399`;
const dup = (expr: string) =>
  `indexable = 1 AND ${expr} <> '' AND ${expr} IN (SELECT ${expr} FROM pages WHERE indexable = 1 AND ${expr} <> '' GROUP BY ${expr} HAVING COUNT(*) > 1)`;

export const ISSUE_AREAS: IssueArea[] = [
  {
    id: 'response',
    from: 'crawled_urls',
    base: null,
    filters: [
      { id: '3xx', severity: 'notice', label: 'Weiterleitungen (3xx)', cond: REDIRECT },
      { id: '4xx', severity: 'error', label: 'Client-Fehler (4xx)', cond: `status BETWEEN 400 AND 499` },
      { id: '5xx', severity: 'error', label: 'Server-Fehler (5xx)', cond: `status >= 500` },
      { id: 'no-response', severity: 'warning', label: 'Keine Antwort', cond: `status = 0 AND blocked = 0` },
      { id: 'blocked', severity: 'notice', label: 'Durch robots.txt blockiert', cond: `blocked = 1` },
      {
        id: 'chain',
        severity: 'warning',
        label: 'Weiterleitungsketten',
        cond: `${REDIRECT} AND redirect_url <> '' AND redirect_url IN (SELECT url FROM crawled_urls WHERE ${REDIRECT})`,
      },
    ],
  },
  {
    id: 'url',
    from: 'crawled_urls',
    base: `scope = 'internal'`,
    filters: [
      { id: 'uppercase', severity: 'notice', label: 'URL mit Großbuchstaben', cond: `path GLOB '*[A-Z]*'` },
      { id: 'underscores', severity: 'notice', label: 'URL mit Unterstrichen', cond: `instr(path, '_') > 0` },
      { id: 'params', severity: 'notice', label: 'URL mit Parametern', cond: `instr(url, '?') > 0` },
      {
        id: 'non-ascii',
        severity: 'notice',
        label: 'URL mit Nicht-ASCII-Zeichen',
        cond: `url REGEXP '[^\\x00-\\x7f]|%[89a-fA-F][0-9a-fA-F]'`,
      },
      { id: 'spaces', severity: 'notice', label: 'URL mit Leerzeichen', cond: `instr(url, '%20') > 0 OR instr(url, ' ') > 0` },
      { id: 'multi-slash', severity: 'notice', label: 'URL mit mehrfachen Slashes', cond: `instr(path, '//') > 0` },
      { id: 'long', severity: 'notice', label: 'URL über 115 Zeichen', cond: `length(url) > 115` },
    ],
  },
  {
    id: 'titles',
    from: 'pages',
    base: null,
    filters: [
      { id: 'missing', severity: 'error', label: 'Title fehlt', cond: `coalesce(title, '') = ''` },
      { id: 'duplicate', severity: 'warning', label: 'Doppelte Titles', cond: dup('title') },
      { id: 'over60', severity: 'notice', label: 'Title über 60 Zeichen', cond: `length(title) > 60` },
      { id: 'under30', severity: 'notice', label: 'Title unter 30 Zeichen', cond: `length(title) BETWEEN 1 AND 29` },
      {
        id: 'same-h1',
        severity: 'notice',
        label: 'Title identisch mit H1',
        cond: `title <> '' AND lower(title) = lower(coalesce(${H1}, ''))`,
      },
      { id: 'multiple', severity: 'warning', label: 'Mehrere Title-Elemente', cond: `title_count > 1` },
    ],
  },
  {
    id: 'descriptions',
    from: 'pages',
    base: null,
    filters: [
      { id: 'missing', severity: 'warning', label: 'Meta Description fehlt', cond: `coalesce(meta_description, '') = ''` },
      { id: 'duplicate', severity: 'warning', label: 'Doppelte Meta Descriptions', cond: dup('meta_description') },
      {
        id: 'over155',
        severity: 'notice',
        label: 'Meta Description über 155 Zeichen',
        cond: `length(meta_description) > 155`,
      },
      {
        id: 'under70',
        severity: 'notice',
        label: 'Meta Description unter 70 Zeichen',
        cond: `length(meta_description) BETWEEN 1 AND 69`,
      },
      { id: 'multiple', severity: 'warning', label: 'Mehrere Meta Descriptions', cond: `meta_description_count > 1` },
    ],
  },
  {
    id: 'h1',
    from: 'pages',
    base: null,
    filters: [
      { id: 'missing', severity: 'warning', label: 'H1 fehlt', cond: `h1_count = 0 OR coalesce(${H1}, '') = ''` },
      { id: 'duplicate', severity: 'notice', label: 'Doppelte H1', cond: dup(H1) },
      { id: 'over70', severity: 'notice', label: 'H1 über 70 Zeichen', cond: `length(${H1}) > 70` },
      { id: 'multiple', severity: 'notice', label: 'Mehrere H1', cond: `h1_count > 1` },
    ],
  },
  {
    id: 'h2',
    from: 'pages',
    base: null,
    filters: [
      { id: 'missing', severity: 'notice', label: 'H2 fehlt', cond: `h2_count = 0` },
      {
        id: 'over70',
        severity: 'notice',
        label: 'H2 über 70 Zeichen',
        cond: `length(json_extract(h2, '$[0]')) > 70 OR length(json_extract(h2, '$[1]')) > 70`,
      },
    ],
  },
  {
    id: 'content',
    from: 'pages',
    base: null,
    filters: [
      { id: 'exact-duplicates', severity: 'warning', label: 'Exakt doppelter Inhalt', cond: dup('hash') },
      { id: 'thin', severity: 'notice', label: 'Wenig Inhalt (< 200 Wörter)', cond: `word_count < 200` },
    ],
  },
  {
    id: 'images',
    from: 'crawled_urls',
    base: `kind = 'image'`,
    filters: [
      { id: 'over100kb', severity: 'warning', label: 'Bilder über 100 KB', cond: `size > 102400` },
      { id: 'missing-alt', severity: 'warning', label: 'Bilder ohne Alt-Text', cond: `missing_alt_refs > 0` },
      { id: 'broken', severity: 'error', label: 'Defekte Bilder', cond: `status >= 400 OR ${NO_RESPONSE}` },
    ],
  },
  {
    id: 'canonicals',
    from: 'pages',
    base: null,
    filters: [
      { id: 'canonicalised', severity: 'notice', label: 'Kanonisierte Seiten', cond: `canonical <> '' AND canonical <> url` },
      { id: 'missing', severity: 'notice', label: 'Canonical fehlt', cond: `coalesce(canonical, '') = ''` },
      { id: 'multiple', severity: 'warning', label: 'Mehrere Canonicals', cond: `canonical_count > 1` },
      {
        id: 'target-non-indexable',
        severity: 'error',
        label: 'Canonical-Ziel nicht indexierbar',
        cond: `canonical <> '' AND canonical <> url AND canonical IN (SELECT url FROM crawled_urls WHERE indexable = 0)`,
      },
    ],
  },
  {
    id: 'directives',
    from: 'pages',
    base: null,
    filters: [
      {
        id: 'noindex',
        severity: 'warning',
        label: 'Noindex',
        cond: `meta_robots REGEXP '\\b(noindex|none)\\b' OR x_robots_tag REGEXP '\\b(noindex|none)\\b'`,
      },
      {
        id: 'nofollow',
        severity: 'notice',
        label: 'Nofollow',
        cond: `meta_robots REGEXP '\\b(nofollow|none)\\b' OR x_robots_tag REGEXP '\\b(nofollow|none)\\b'`,
      },
    ],
  },
  {
    id: 'hreflang',
    from: 'pages',
    base: null,
    filters: [
      {
        id: 'self-missing',
        severity: 'warning',
        label: 'Hreflang ohne Self-Reference',
        cond: `json_array_length(hreflang) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(hreflang) h WHERE json_extract(h.value, '$.url') = url)`,
      },
      {
        id: 'x-default-missing',
        severity: 'notice',
        label: 'Hreflang ohne x-default',
        cond: `json_array_length(hreflang) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(hreflang) h WHERE lower(json_extract(h.value, '$.lang')) = 'x-default')`,
      },
      {
        id: 'target-not-200',
        severity: 'error',
        label: 'Hreflang-Ziel nicht 200',
        cond: `EXISTS (SELECT 1 FROM json_each(hreflang) h WHERE json_extract(h.value, '$.url') IN (SELECT url FROM crawled_urls WHERE status <> 200))`,
      },
      {
        id: 'no-return',
        severity: 'warning',
        label: 'Hreflang-Rückverweis fehlt',
        cond:
          `id IN (SELECT p.id FROM pages p, json_each(p.hreflang) h JOIN pages t ON t.url = json_extract(h.value, '$.url') ` +
          `WHERE t.url <> p.url AND NOT EXISTS (SELECT 1 FROM json_each(t.hreflang) b WHERE json_extract(b.value, '$.url') = p.url))`,
      },
    ],
  },
  {
    id: 'sitemaps',
    from: 'crawled_urls',
    base: `scope = 'internal' AND kind = 'html'`,
    needsSitemap: true,
    filters: [
      {
        id: 'not-in',
        severity: 'notice',
        label: 'Indexierbar, aber nicht in Sitemap',
        cond: `indexable = 1 AND in_sitemap = 0`,
      },
      {
        id: 'orphan',
        severity: 'warning',
        label: 'Verwaiste Seiten (nur in Sitemap)',
        cond: `in_sitemap = 1 AND inlinks = 0 AND depth IS NULL`,
      },
      {
        id: 'non-indexable',
        severity: 'warning',
        label: 'Nicht indexierbare URLs in Sitemap',
        cond: `in_sitemap = 1 AND indexable = 0`,
      },
    ],
  },
  {
    id: 'structured',
    from: 'pages',
    base: null,
    filters: [
      { id: 'missing', severity: 'notice', label: 'Keine strukturierten Daten', cond: `json_array_length(structured_types) = 0` },
      { id: 'errors', severity: 'error', label: 'JSON-LD mit Parse-Fehlern', cond: `structured_errors > 0` },
    ],
  },
  {
    id: 'security',
    from: 'crawled_urls',
    base: `scope = 'internal'`,
    filters: [
      { id: 'http', severity: 'error', label: 'Unverschlüsselte HTTP-URLs', cond: `url GLOB 'http://*'` },
      { id: 'mixed', severity: 'warning', label: 'Mixed Content', cond: `mixed_content = 1` },
      {
        id: 'hsts-missing',
        severity: 'notice',
        label: 'HSTS-Header fehlt',
        cond: `url GLOB 'https://*' AND kind = 'html' AND status = 200 AND hsts = 0`,
      },
    ],
  },
  {
    id: 'links',
    from: 'pages',
    base: null,
    filters: [
      { id: 'deep', severity: 'notice', label: 'Hohe Klicktiefe (> 3)', cond: `depth > 3` },
      { id: 'no-outlinks', severity: 'warning', label: 'Keine internen Outlinks', cond: `outlinks = 0` },
      { id: 'one-inlink', severity: 'notice', label: 'Nur ein interner Inlink', cond: `inlinks <= 1 AND depth IS NOT 0` },
    ],
  },
];

/** Klammert eine Bedingung, die auf oberster Ebene OR enthält (damit `… AND <where>` stimmt). */
const group = (cond: string) => (/ OR /.test(cond) ? `(${cond})` : cond);

/** Die SQL-Bedingung, mit der `SELECT … FROM <area.from> WHERE <where>` genau die betroffenen URLs liefert. */
export function issueWhere(area: IssueArea, filter: IssueFilter): string {
  return area.base ? `${area.base} AND ${group(filter.cond)}` : group(filter.cond);
}
