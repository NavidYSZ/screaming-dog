/**
 * SEO-Logik: Bereiche, ihre Basis, Filter und Issues.
 * Jeder Filter mit `severity` ist ein Issue und braucht `issue` (eigenständiges Label),
 * `description` und `fix`.
 */
import type { LucideIcon } from 'lucide-react';
import {
  Anchor,
  Bot,
  Braces,
  FileText,
  FolderTree,
  Globe,
  Heading1,
  Heading2,
  Image as ImageIcon,
  Languages,
  Link,
  Map as MapIcon,
  Server,
  ShieldCheck,
  TextQuote,
  Type,
  Waypoints,
} from 'lucide-react';
import type { UrlRecord } from '../../../shared/types.ts';
import type { Ctx } from './derive.ts';
import type { AreaId } from './store.ts';
import { pathOf } from './format.ts';

export type Severity = 'error' | 'warning' | 'notice';
export const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };

export interface FilterDef {
  id: string;
  label: string;
  test: (r: UrlRecord, ctx: Ctx) => boolean;
  severity?: Severity;
  /** Eigenständiges Label für Issue-Listen, z. B. „Title fehlt“. */
  issue?: string;
  description?: string;
  fix?: string;
}

export type GroupId = 'crawl' | 'onpage' | 'indexing' | 'tech';
export const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'crawl', label: 'Crawl' },
  { id: 'onpage', label: 'On-Page' },
  { id: 'indexing', label: 'Indexierung' },
  { id: 'tech', label: 'Technik' },
];

export interface AreaDef {
  id: AreaId;
  label: string;
  group: GroupId;
  icon: LucideIcon;
  base: (r: UrlRecord, ctx: Ctx) => boolean;
  filters: FilterDef[];
  columns: string[];
}

// ─────────────────────────────────── Helfer ────────────────────────────────────

export const isHtmlOk = (r: UrlRecord) => r.scope === 'internal' && r.kind === 'html' && r.status === 200;
const isDupCandidate = (r: UrlRecord) => r.indexable && isHtmlOk(r);
const dup = (map: Map<string, number>, v: string | null | undefined) => {
  const t = v?.trim();
  return !!t && (map.get(t) ?? 0) >= 2;
};
const len = (s: string | null | undefined) => (s ? s.trim().length : 0);
const robotsNoindex = (s: string | null) => !!s && /\b(noindex|none)\b/.test(s);
const robotsNofollow = (s: string | null) => !!s && /\b(nofollow|none)\b/.test(s);
const isRedirect = (r: UrlRecord) => r.status >= 300 && r.status < 400;
const noResponse = (r: UrlRecord) => r.status === 0 && !r.blocked;

function kindFilters(kinds: { id: string; label: string; kinds: UrlRecord['kind'][] }[]): FilterDef[] {
  return kinds.map((k) => ({ id: k.id, label: k.label, test: (r) => k.kinds.includes(r.kind) }));
}

// ─────────────────────────────────── Bereiche ───────────────────────────────────

export const AREAS: AreaDef[] = [
  {
    id: 'internal',
    label: 'Intern',
    group: 'crawl',
    icon: FolderTree,
    base: (r) => r.scope === 'internal',
    filters: kindFilters([
      { id: 'html', label: 'HTML', kinds: ['html'] },
      { id: 'js', label: 'JavaScript', kinds: ['js'] },
      { id: 'css', label: 'CSS', kinds: ['css'] },
      { id: 'image', label: 'Bilder', kinds: ['image'] },
      { id: 'pdf', label: 'PDF', kinds: ['pdf'] },
      { id: 'other', label: 'Sonstige', kinds: ['other'] },
    ]),
    columns: [
      'url', 'status', 'contentType', 'indexability', 'title', 'titleLen', 'desc', 'descLen', 'h1',
      'canonical', 'metaRobots', 'words', 'size', 'responseTime', 'depth', 'inlinks', 'outlinks',
    ],
  },
  {
    id: 'external',
    label: 'Extern',
    group: 'crawl',
    icon: Globe,
    base: (r) => r.scope === 'external',
    filters: kindFilters([
      { id: 'html', label: 'HTML', kinds: ['html'] },
      { id: 'image', label: 'Bilder', kinds: ['image'] },
      { id: 'css', label: 'CSS', kinds: ['css'] },
      { id: 'js', label: 'JavaScript', kinds: ['js'] },
      { id: 'other', label: 'Sonstige', kinds: ['other', 'pdf'] },
    ]),
    columns: ['url', 'status', 'statusText', 'contentType', 'responseTime', 'inlinks'],
  },
  {
    id: 'response',
    label: 'Response Codes',
    group: 'crawl',
    icon: Server,
    base: () => true,
    filters: [
      { id: '2xx', label: 'Erfolg (2xx)', test: (r) => r.status >= 200 && r.status < 300 },
      {
        id: '3xx',
        label: 'Weiterleitung (3xx)',
        test: isRedirect,
        severity: 'notice',
        issue: 'Weiterleitungen (3xx)',
        description:
          'Die URL leitet auf eine andere Adresse weiter. Intern verlinkte Weiterleitungen kosten Ladezeit und Crawl-Budget.',
        fix: 'Interne Links direkt auf das Weiterleitungsziel setzen.',
      },
      {
        id: '4xx',
        label: 'Client-Fehler (4xx)',
        test: (r) => r.status >= 400 && r.status < 500,
        severity: 'error',
        issue: 'Client-Fehler (4xx)',
        description:
          'Die URL liefert einen 4xx-Status, meist 404 (nicht gefunden). Nutzer landen auf einer Fehlerseite, Linkkraft geht verloren.',
        fix: 'Verweisende Links korrigieren oder entfernen; verschobene Inhalte per 301 auf die neue Adresse weiterleiten.',
      },
      {
        id: '5xx',
        label: 'Server-Fehler (5xx)',
        test: (r) => r.status >= 500,
        severity: 'error',
        issue: 'Server-Fehler (5xx)',
        description:
          'Der Server konnte die Anfrage nicht verarbeiten. Häufen sich 5xx-Antworten, crawlt Google seltener und entfernt Seiten im Zweifel aus dem Index.',
        fix: 'Server-Logs prüfen und die Ursache beheben (Anwendungsfehler, Überlastung, Timeouts).',
      },
      {
        id: 'no-response',
        label: 'Keine Antwort',
        test: noResponse,
        severity: 'warning',
        issue: 'Keine Antwort',
        description:
          'Die URL hat nicht geantwortet (Timeout, DNS-, Verbindungs- oder Zertifikatsfehler). Für Suchmaschinen ist sie nicht erreichbar.',
        fix: 'Erreichbarkeit, DNS und Zertifikat prüfen; bei langsamen Servern den Timeout in den Einstellungen erhöhen.',
      },
      {
        id: 'blocked',
        label: 'Durch robots.txt blockiert',
        test: (r) => r.blocked,
        severity: 'notice',
        issue: 'Durch robots.txt blockiert',
        description:
          'Die robots.txt verbietet das Abrufen dieser URL. Suchmaschinen sehen den Inhalt nicht, können die URL aber trotzdem ohne Inhalt indexieren.',
        fix: 'Prüfen, ob die Sperre gewollt ist. Seiten, die nicht in den Index sollen, besser per noindex ausschließen.',
      },
      {
        id: 'chain',
        label: 'Weiterleitungskette',
        test: (r, ctx) => {
          if (!isRedirect(r) || !r.redirectUrl) return false;
          const t = ctx.byUrl.get(r.redirectUrl);
          return !!t && isRedirect(t);
        },
        severity: 'warning',
        issue: 'Weiterleitungsketten',
        description:
          'Das Weiterleitungsziel leitet selbst weiter. Jede zusätzliche Stufe kostet Ladezeit und Crawl-Budget; Google folgt nur wenigen Sprüngen.',
        fix: 'Jede Weiterleitung direkt auf das Endziel zeigen lassen und interne Links auf das Endziel aktualisieren.',
      },
    ],
    columns: ['url', 'scope', 'status', 'statusText', 'redirectUrl', 'responseTime', 'inlinks'],
  },
  {
    id: 'url',
    label: 'URL',
    group: 'crawl',
    icon: Link,
    base: (r) => r.scope === 'internal',
    filters: [
      {
        id: 'uppercase',
        label: 'Großbuchstaben',
        test: (r) => /[A-Z]/.test(pathOf(r.url)),
        severity: 'notice',
        issue: 'URL mit Großbuchstaben',
        description:
          'Der Pfad enthält Großbuchstaben. URLs unterscheiden Groß- und Kleinschreibung, abweichende Schreibweisen erzeugen Duplikate.',
        fix: 'Durchgängig Kleinbuchstaben verwenden und abweichende Schreibweisen per 301 weiterleiten.',
      },
      {
        id: 'underscores',
        label: 'Unterstriche',
        test: (r) => pathOf(r.url).includes('_'),
        severity: 'notice',
        issue: 'URL mit Unterstrichen',
        description:
          'Der Pfad enthält Unterstriche. Google wertet Bindestriche als Worttrenner, Unterstriche dagegen nicht.',
        fix: 'Bindestriche statt Unterstrichen verwenden.',
      },
      {
        id: 'params',
        label: 'Parameter',
        test: (r) => r.url.includes('?'),
        severity: 'notice',
        issue: 'URL mit Parametern',
        description:
          'Die URL enthält Parameter. Parameter erzeugen schnell viele Varianten derselben Seite und binden Crawl-Budget.',
        fix: 'Wo möglich sprechende Pfade nutzen; Parameter-Varianten per Canonical auf die Hauptversion verweisen.',
      },
      {
        id: 'non-ascii',
        label: 'Nicht-ASCII',
        test: (r) => /[^\x00-\x7f]|%[89a-f][0-9a-f]/i.test(r.url),
        severity: 'notice',
        issue: 'URL mit Nicht-ASCII-Zeichen',
        description:
          'Die URL enthält Zeichen außerhalb von ASCII, etwa Umlaute. Sie werden je nach System unterschiedlich kodiert, Links werden schwer lesbar.',
        fix: 'Umlaute und Sonderzeichen umschreiben (ä → ae) und überall dieselbe Schreibweise verlinken.',
      },
      {
        id: 'spaces',
        label: 'Leerzeichen',
        test: (r) => r.url.includes('%20') || r.url.includes(' '),
        severity: 'notice',
        issue: 'URL mit Leerzeichen',
        description: 'Die URL enthält Leerzeichen (%20). Sie sind fehleranfällig und machen Links schwer teilbar.',
        fix: 'Leerzeichen durch Bindestriche ersetzen.',
      },
      {
        id: 'multi-slash',
        label: 'Mehrfache Slashes',
        test: (r) => pathOf(r.url).includes('//'),
        severity: 'notice',
        issue: 'URL mit mehrfachen Slashes',
        description:
          'Der Pfad enthält doppelte Schrägstriche. Das deutet auf falsch zusammengesetzte Links hin und kann Duplikate erzeugen.',
        fix: 'Die Linkquelle korrigieren und die Variante per 301 auf die saubere URL weiterleiten.',
      },
      {
        id: 'long',
        label: 'Über 115 Zeichen',
        test: (r) => r.url.length > 115,
        severity: 'notice',
        issue: 'URL über 115 Zeichen',
        description: 'Die URL ist länger als 115 Zeichen. Lange URLs werden in Suchergebnissen gekürzt und sind schwer zu teilen.',
        fix: 'Kürzere, sprechende URLs mit den wichtigsten Begriffen verwenden.',
      },
    ],
    columns: ['url', 'urlLength', 'kind', 'status', 'indexability'],
  },
  {
    id: 'titles',
    label: 'Page Titles',
    group: 'onpage',
    icon: Type,
    base: isHtmlOk,
    filters: [
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => !len(r.title),
        severity: 'error',
        issue: 'Title fehlt',
        description:
          'Die Seite hat keinen oder einen leeren Title. Er ist eines der wichtigsten Relevanzsignale und meist die Überschrift im Suchergebnis.',
        fix: 'Einen eindeutigen, beschreibenden Title mit dem wichtigsten Suchbegriff ergänzen.',
      },
      {
        id: 'duplicate',
        label: 'Duplikat',
        test: (r, ctx) => isDupCandidate(r) && dup(ctx.dupTitle, r.title),
        severity: 'warning',
        issue: 'Doppelte Titles',
        description:
          'Mehrere indexierbare Seiten haben denselben Title. Suchmaschinen können sie schlechter unterscheiden, die Seiten konkurrieren miteinander.',
        fix: 'Jeder Seite einen eigenen Title geben, der ihren Inhalt beschreibt.',
      },
      {
        id: 'over60',
        label: 'Über 60 Zeichen',
        test: (r) => len(r.title) > 60,
        severity: 'notice',
        issue: 'Title über 60 Zeichen',
        description: 'Der Title ist länger als 60 Zeichen und wird im Suchergebnis voraussichtlich gekürzt.',
        fix: 'Auf rund 50–60 Zeichen kürzen, die wichtigsten Begriffe nach vorn.',
      },
      {
        id: 'under30',
        label: 'Unter 30 Zeichen',
        test: (r) => len(r.title) > 0 && len(r.title) < 30,
        severity: 'notice',
        issue: 'Title unter 30 Zeichen',
        description: 'Der Title ist kürzer als 30 Zeichen und nutzt den Platz im Suchergebnis kaum.',
        fix: 'Um relevante Begriffe oder den Markennamen ergänzen.',
      },
      {
        id: 'same-h1',
        label: 'Identisch mit H1',
        test: (r) => !!len(r.title) && r.title!.trim().toLowerCase() === (r.h1[0] ?? '').trim().toLowerCase(),
        severity: 'notice',
        issue: 'Title identisch mit H1',
        description:
          'Title und H1 sind identisch. Das ist kein Fehler, verschenkt aber die Chance, weitere Suchbegriffe abzudecken.',
        fix: 'Den Title für das Suchergebnis formulieren, die H1 für den Leser auf der Seite.',
      },
      {
        id: 'multiple',
        label: 'Mehrfach',
        test: (r) => r.titleCount > 1,
        severity: 'warning',
        issue: 'Mehrere Title-Elemente',
        description: 'Die Seite enthält mehr als ein <title>-Element. Welches Suchmaschinen verwenden, ist nicht vorhersehbar.',
        fix: 'Nur ein <title>-Element im <head> ausgeben.',
      },
    ],
    columns: ['url', 'title', 'titleLen', 'h1', 'indexability'],
  },
  {
    id: 'descriptions',
    label: 'Meta Description',
    group: 'onpage',
    icon: TextQuote,
    base: isHtmlOk,
    filters: [
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => !len(r.metaDescription),
        severity: 'warning',
        issue: 'Meta Description fehlt',
        description:
          'Die Seite hat keine Meta Description. Google baut das Snippet dann selbst aus dem Seitentext, oft weniger überzeugend.',
        fix: 'Eine eigene Description mit 120–155 Zeichen schreiben, die zum Klick einlädt.',
      },
      {
        id: 'duplicate',
        label: 'Duplikat',
        test: (r, ctx) => isDupCandidate(r) && dup(ctx.dupDesc, r.metaDescription),
        severity: 'warning',
        issue: 'Doppelte Meta Descriptions',
        description:
          'Mehrere indexierbare Seiten teilen dieselbe Meta Description. Ihre Snippets lassen sich im Suchergebnis kaum unterscheiden.',
        fix: 'Für jede Seite eine eigene Description schreiben.',
      },
      {
        id: 'over155',
        label: 'Über 155 Zeichen',
        test: (r) => len(r.metaDescription) > 155,
        severity: 'notice',
        issue: 'Meta Description über 155 Zeichen',
        description: 'Die Meta Description ist länger als 155 Zeichen und wird im Suchergebnis voraussichtlich gekürzt.',
        fix: 'Auf höchstens 155 Zeichen kürzen, die Kernaussage zuerst.',
      },
      {
        id: 'under70',
        label: 'Unter 70 Zeichen',
        test: (r) => len(r.metaDescription) > 0 && len(r.metaDescription) < 70,
        severity: 'notice',
        issue: 'Meta Description unter 70 Zeichen',
        description: 'Die Meta Description ist kürzer als 70 Zeichen und nutzt den Platz im Snippet kaum.',
        fix: 'Nutzen, Inhalt und eine Handlungsaufforderung ergänzen.',
      },
      {
        id: 'multiple',
        label: 'Mehrfach',
        test: (r) => r.metaDescriptionCount > 1,
        severity: 'warning',
        issue: 'Mehrere Meta Descriptions',
        description: 'Die Seite enthält mehrere Meta Descriptions. Welche verwendet wird, ist nicht vorhersehbar.',
        fix: 'Nur eine Meta Description ausgeben.',
      },
    ],
    columns: ['url', 'desc', 'descLen', 'indexability'],
  },
  {
    id: 'h1',
    label: 'H1',
    group: 'onpage',
    icon: Heading1,
    base: isHtmlOk,
    filters: [
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => r.h1Count === 0 || !len(r.h1[0]),
        severity: 'warning',
        issue: 'H1 fehlt',
        description:
          'Die Seite hat keine H1. Die Hauptüberschrift hilft Nutzern und Suchmaschinen, das Thema der Seite zu erfassen.',
        fix: 'Eine aussagekräftige H1 ergänzen, die das Thema der Seite benennt.',
      },
      {
        id: 'duplicate',
        label: 'Duplikat',
        test: (r, ctx) => isDupCandidate(r) && dup(ctx.dupH1, r.h1[0]),
        severity: 'notice',
        issue: 'Doppelte H1',
        description: 'Mehrere indexierbare Seiten haben dieselbe H1. Das deutet auf ähnliche oder schablonenhafte Inhalte hin.',
        fix: 'Jede H1 auf den konkreten Inhalt der Seite zuschneiden.',
      },
      {
        id: 'over70',
        label: 'Über 70 Zeichen',
        test: (r) => len(r.h1[0]) > 70,
        severity: 'notice',
        issue: 'H1 über 70 Zeichen',
        description: 'Die H1 ist länger als 70 Zeichen. Lange Überschriften sind schwer zu erfassen.',
        fix: 'Die Überschrift kurz und prägnant formulieren.',
      },
      {
        id: 'multiple',
        label: 'Mehrfach',
        test: (r) => r.h1Count > 1,
        severity: 'notice',
        issue: 'Mehrere H1',
        description: 'Die Seite hat mehr als eine H1. Das ist erlaubt, verwässert aber oft die Gliederung.',
        fix: 'Eine H1 als Hauptüberschrift verwenden, weitere Überschriften als H2–H6 auszeichnen.',
      },
    ],
    columns: ['url', 'h1', 'h1Len', 'h1Second', 'h1Count', 'indexability'],
  },
  {
    id: 'h2',
    label: 'H2',
    group: 'onpage',
    icon: Heading2,
    base: isHtmlOk,
    filters: [
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => r.h2Count === 0,
        severity: 'notice',
        issue: 'H2 fehlt',
        description: 'Die Seite hat keine H2. Zwischenüberschriften gliedern den Inhalt und erleichtern das Überfliegen.',
        fix: 'Längere Inhalte mit H2-Zwischenüberschriften gliedern.',
      },
      {
        id: 'over70',
        label: 'Über 70 Zeichen',
        test: (r) => r.h2.some((h) => len(h) > 70),
        severity: 'notice',
        issue: 'H2 über 70 Zeichen',
        description: 'Eine H2 ist länger als 70 Zeichen. Lange Zwischenüberschriften erschweren das Überfliegen.',
        fix: 'Zwischenüberschriften kurz und konkret halten.',
      },
      { id: 'multiple', label: 'Mehrfach', test: (r) => r.h2Count > 1 },
    ],
    columns: ['url', 'h2', 'h2Second', 'h2Count'],
  },
  {
    id: 'content',
    label: 'Inhalt',
    group: 'onpage',
    icon: FileText,
    base: isHtmlOk,
    filters: [
      {
        id: 'exact-duplicates',
        label: 'Exakte Duplikate',
        test: (r, ctx) => isDupCandidate(r) && dup(ctx.dupHash, r.hash),
        severity: 'warning',
        issue: 'Exakt doppelter Inhalt',
        description:
          'Mehrere indexierbare Seiten haben exakt denselben sichtbaren Text. Suchmaschinen wählen dann selbst eine Version aus.',
        fix: 'Duplikate zusammenführen und per 301 weiterleiten oder per Canonical auf die Hauptversion verweisen.',
      },
      {
        id: 'thin',
        label: 'Wenig Inhalt',
        test: (r) => r.wordCount < 200,
        severity: 'notice',
        issue: 'Wenig Inhalt (< 200 Wörter)',
        description: 'Die Seite hat weniger als 200 Wörter. Dünne Inhalte beantworten Suchanfragen selten ausreichend.',
        fix: 'Den Inhalt ausbauen oder die Seite mit einer thematisch passenden zusammenlegen.',
      },
    ],
    columns: ['url', 'words', 'size', 'lang', 'title', 'indexability'],
  },
  {
    id: 'images',
    label: 'Bilder',
    group: 'onpage',
    icon: ImageIcon,
    base: (r) => r.kind === 'image',
    filters: [
      {
        id: 'over100kb',
        label: 'Über 100 KB',
        test: (r) => r.size > 100 * 1024,
        severity: 'warning',
        issue: 'Bilder über 100 KB',
        description: 'Die Bilddatei ist größer als 100 KB und verlängert die Ladezeit der Seiten, die sie einbinden.',
        fix: 'Bild komprimieren, auf die angezeigte Größe skalieren und moderne Formate wie WebP oder AVIF nutzen.',
      },
      {
        id: 'missing-alt',
        label: 'Alt-Text fehlt',
        test: (r) => r.missingAltRefs > 0,
        severity: 'warning',
        issue: 'Bilder ohne Alt-Text',
        description:
          'Das Bild ist mindestens einmal ohne Alt-Text eingebunden. Alt-Texte sind für Screenreader und die Bildersuche wichtig.',
        fix: 'Einen kurzen, beschreibenden Alt-Text ergänzen.',
      },
      {
        id: 'broken',
        label: 'Defekt',
        test: (r) => r.status >= 400 || noResponse(r),
        severity: 'error',
        issue: 'Defekte Bilder',
        description: 'Das Bild lädt nicht (Fehlerstatus oder keine Antwort). Besucher sehen eine leere Fläche.',
        fix: 'Den Bildpfad korrigieren oder die Einbindung entfernen.',
      },
    ],
    columns: ['url', 'scope', 'status', 'size', 'contentType', 'inlinks', 'missingAlt'],
  },
  {
    id: 'canonicals',
    label: 'Canonicals',
    group: 'indexing',
    icon: Anchor,
    base: isHtmlOk,
    filters: [
      { id: 'self', label: 'Selbstreferenzierend', test: (r) => r.canonical === r.url },
      {
        id: 'canonicalised',
        label: 'Kanonisiert',
        test: (r) => !!r.canonical && r.canonical !== r.url,
        severity: 'notice',
        issue: 'Kanonisierte Seiten',
        description:
          'Die Seite verweist per Canonical auf eine andere URL und wird deshalb voraussichtlich nicht selbst indexiert.',
        fix: 'Prüfen, ob das gewollt ist, und interne Links direkt auf die kanonische URL setzen.',
      },
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => !r.canonical,
        severity: 'notice',
        issue: 'Canonical fehlt',
        description:
          'Die Seite hat kein Canonical. Bei Parametern oder Duplikaten fehlt Suchmaschinen dann der Hinweis auf die bevorzugte Version.',
        fix: 'Ein selbstreferenzierendes Canonical ergänzen.',
      },
      {
        id: 'multiple',
        label: 'Mehrfach',
        test: (r) => r.canonicalCount > 1,
        severity: 'warning',
        issue: 'Mehrere Canonicals',
        description: 'Die Seite enthält mehrere Canonical-Angaben. Bei widersprüchlichen Signalen ignoriert Google sie alle.',
        fix: 'Nur ein Canonical ausgeben – im HTML oder im HTTP-Header, nicht abweichend in beiden.',
      },
      {
        id: 'target-non-indexable',
        label: 'Ziel nicht indexierbar',
        test: (r, ctx) => {
          if (!r.canonical || r.canonical === r.url) return false;
          const t = ctx.byUrl.get(r.canonical);
          return !!t && !t.indexable;
        },
        severity: 'error',
        issue: 'Canonical-Ziel nicht indexierbar',
        description:
          'Das Canonical zeigt auf eine URL, die selbst nicht indexierbar ist (Weiterleitung, Fehler, noindex). Das Signal läuft ins Leere.',
        fix: 'Das Canonical auf eine indexierbare URL mit Status 200 setzen.',
      },
    ],
    columns: ['url', 'canonical', 'canonicalType', 'indexability'],
  },
  {
    id: 'directives',
    label: 'Directives',
    group: 'indexing',
    icon: Bot,
    base: isHtmlOk,
    filters: [
      {
        id: 'noindex',
        label: 'Noindex',
        test: (r) => robotsNoindex(r.metaRobots) || robotsNoindex(r.xRobotsTag),
        severity: 'warning',
        issue: 'Noindex',
        description: 'Die Seite schließt sich per Meta Robots oder X-Robots-Tag selbst aus dem Index aus.',
        fix: 'Sicherstellen, dass das gewollt ist – sonst noindex entfernen.',
      },
      {
        id: 'nofollow',
        label: 'Nofollow',
        test: (r) => robotsNofollow(r.metaRobots) || robotsNofollow(r.xRobotsTag),
        severity: 'notice',
        issue: 'Nofollow',
        description:
          'Die Seite verbietet Suchmaschinen, ihren Links zu folgen. Verlinkte Seiten erhalten von hier keine Signale.',
        fix: 'nofollow entfernen, sofern es nicht bewusst gesetzt ist.',
      },
      { id: 'x-robots', label: 'X-Robots-Tag', test: (r) => !!r.xRobotsTag },
    ],
    columns: ['url', 'metaRobots', 'xRobots', 'indexability'],
  },
  {
    id: 'hreflang',
    label: 'Hreflang',
    group: 'indexing',
    icon: Languages,
    base: isHtmlOk,
    filters: [
      { id: 'has', label: 'Mit Hreflang', test: (r) => r.hreflang.length > 0 },
      {
        id: 'self-missing',
        label: 'Self-Reference fehlt',
        test: (r) => r.hreflang.length > 0 && !r.hreflang.some((h) => h.url === r.url),
        severity: 'warning',
        issue: 'Hreflang ohne Self-Reference',
        description:
          'Die Hreflang-Angaben enthalten keinen Eintrag für die Seite selbst. Ohne Selbstreferenz wertet Google die Gruppe unter Umständen nicht aus.',
        fix: 'Die Seite mit ihrer eigenen Sprache in die Hreflang-Gruppe aufnehmen.',
      },
      {
        id: 'x-default-missing',
        label: 'x-default fehlt',
        test: (r) => r.hreflang.length > 0 && !r.hreflang.some((h) => h.lang.toLowerCase() === 'x-default'),
        severity: 'notice',
        issue: 'Hreflang ohne x-default',
        description: 'Es gibt keinen x-default-Eintrag für Nutzer, deren Sprache keiner der Varianten entspricht.',
        fix: 'Einen x-default-Eintrag auf die Sprachauswahl oder die Hauptversion ergänzen.',
      },
      {
        id: 'target-not-200',
        label: 'Ziel nicht 200',
        test: (r, ctx) =>
          r.hreflang.some((h) => {
            const t = ctx.byUrl.get(h.url);
            return !!t && t.status !== 200;
          }),
        severity: 'error',
        issue: 'Hreflang-Ziel nicht 200',
        description:
          'Mindestens ein Hreflang-Ziel liefert nicht Status 200 (Weiterleitung, Fehler, blockiert). Solche Verweise ignoriert Google.',
        fix: 'Hreflang-Ziele auf die finalen URLs mit Status 200 setzen.',
      },
      {
        id: 'no-return',
        label: 'Rückverweis fehlt',
        test: (r, ctx) =>
          r.hreflang.some((h) => {
            if (h.url === r.url) return false;
            const t = ctx.byUrl.get(h.url);
            return !!t && isHtmlOk(t) && !t.hreflang.some((b) => b.url === r.url);
          }),
        severity: 'warning',
        issue: 'Hreflang-Rückverweis fehlt',
        description:
          'Eine verlinkte Sprachversion verweist nicht zurück auf diese Seite. Hreflang muss gegenseitig sein, sonst ignoriert Google die Angabe.',
        fix: 'Auf jeder Sprachversion die vollständige Hreflang-Gruppe inklusive Rückverweis ausgeben.',
      },
    ],
    columns: ['url', 'hreflangLangs', 'hreflangCount', 'htmlLang', 'indexability'],
  },
  {
    id: 'sitemaps',
    label: 'Sitemaps',
    group: 'indexing',
    icon: MapIcon,
    base: (r) => r.scope === 'internal' && r.kind === 'html',
    filters: [
      { id: 'in', label: 'In Sitemap', test: (r, ctx) => ctx.hasSitemap && r.inSitemap },
      {
        id: 'not-in',
        label: 'Nicht in Sitemap',
        test: (r, ctx) => ctx.hasSitemap && r.indexable && !r.inSitemap,
        severity: 'notice',
        issue: 'Indexierbar, aber nicht in Sitemap',
        description: 'Die Seite ist indexierbar, steht aber in keiner XML-Sitemap. Suchmaschinen finden sie nur über Links.',
        fix: 'Alle indexierbaren Seiten in die XML-Sitemap aufnehmen.',
      },
      {
        id: 'orphan',
        label: 'Verwaist',
        test: (r, ctx) => ctx.hasSitemap && r.inSitemap && r.inlinks === 0 && r.depth === null,
        severity: 'warning',
        issue: 'Verwaiste Seiten (nur in Sitemap)',
        description:
          'Die Seite steht in der Sitemap, wird intern aber nirgends verlinkt. Ohne interne Links erhält sie kaum Relevanz.',
        fix: 'Die Seite sinnvoll intern verlinken oder, falls veraltet, aus der Sitemap entfernen.',
      },
      {
        id: 'non-indexable',
        label: 'Nicht indexierbar in Sitemap',
        test: (r, ctx) => ctx.hasSitemap && r.inSitemap && !r.indexable,
        severity: 'warning',
        issue: 'Nicht indexierbare URLs in Sitemap',
        description:
          'Die Sitemap enthält eine URL, die nicht indexierbar ist (Weiterleitung, Fehler, noindex, kanonisiert). Das sendet widersprüchliche Signale.',
        fix: 'Nur indexierbare URLs mit Status 200 in die Sitemap aufnehmen.',
      },
    ],
    columns: ['url', 'inSitemap', 'status', 'indexability', 'depth', 'inlinks'],
  },
  {
    id: 'structured',
    label: 'Strukturierte Daten',
    group: 'tech',
    icon: Braces,
    base: isHtmlOk,
    filters: [
      { id: 'present', label: 'Vorhanden', test: (r) => r.structuredTypes.length > 0 },
      {
        id: 'missing',
        label: 'Fehlt',
        test: (r) => r.structuredTypes.length === 0,
        severity: 'notice',
        issue: 'Keine strukturierten Daten',
        description:
          'Die Seite enthält keine strukturierten Daten (JSON-LD oder Microdata). Damit entgehen ihr mögliche Rich Results.',
        fix: 'Passendes Schema.org-Markup ergänzen, etwa Organization, Article, Product oder BreadcrumbList.',
      },
      {
        id: 'errors',
        label: 'Parse-Fehler',
        test: (r) => r.structuredErrors > 0,
        severity: 'error',
        issue: 'JSON-LD mit Parse-Fehlern',
        description: 'Mindestens ein JSON-LD-Block ist kein gültiges JSON und wird von Suchmaschinen komplett ignoriert.',
        fix: 'Den Block mit dem Rich-Results-Test oder einem JSON-Validator prüfen und korrigieren.',
      },
    ],
    columns: ['url', 'structuredTypes', 'structuredErrors', 'indexability'],
  },
  {
    id: 'security',
    label: 'Sicherheit',
    group: 'tech',
    icon: ShieldCheck,
    base: (r) => r.scope === 'internal',
    filters: [
      {
        id: 'http',
        label: 'HTTP-URLs',
        test: (r) => r.url.startsWith('http://'),
        severity: 'error',
        issue: 'Unverschlüsselte HTTP-URLs',
        description: 'Die URL wird unverschlüsselt per HTTP ausgeliefert. Browser warnen davor, und HTTPS ist ein Rankingsignal.',
        fix: 'Die gesamte Website auf HTTPS umstellen und HTTP-URLs per 301 weiterleiten.',
      },
      {
        id: 'mixed',
        label: 'Mixed Content',
        test: (r) => r.mixedContent,
        severity: 'warning',
        issue: 'Mixed Content',
        description: 'Die HTTPS-Seite lädt Ressourcen über unverschlüsseltes HTTP. Browser blockieren sie oder warnen davor.',
        fix: 'Alle Bilder, Skripte, Stylesheets und iframes über HTTPS einbinden.',
      },
      {
        id: 'hsts-missing',
        label: 'HSTS fehlt',
        test: (r) => r.url.startsWith('https://') && isHtmlOk(r) && !r.hsts,
        severity: 'notice',
        issue: 'HSTS-Header fehlt',
        description:
          'Der Header Strict-Transport-Security fehlt. Ohne HSTS können Browser beim ersten Aufruf noch unverschlüsselt verbinden.',
        fix: 'Den HSTS-Header mit ausreichend langer max-age setzen.',
      },
    ],
    columns: ['url', 'protocol', 'mixedContent', 'hsts', 'status'],
  },
  {
    id: 'links',
    label: 'Links',
    group: 'tech',
    icon: Waypoints,
    base: isHtmlOk,
    filters: [
      {
        id: 'deep',
        label: 'Hohe Klicktiefe',
        test: (r) => r.depth !== null && r.depth > 3,
        severity: 'notice',
        issue: 'Hohe Klicktiefe (> 3)',
        description:
          'Die Seite ist erst nach mehr als drei Klicks ab der Startseite erreichbar. Tiefe Seiten werden seltener gecrawlt und schwächer gewichtet.',
        fix: 'Wichtige Seiten näher an die Startseite holen, etwa über Navigation, Hub-Seiten oder Querverlinkung.',
      },
      {
        id: 'no-outlinks',
        label: 'Keine internen Outlinks',
        test: (r) => r.outlinks === 0,
        severity: 'warning',
        issue: 'Keine internen Outlinks',
        description: 'Die Seite verlinkt auf keine andere interne Seite. Nutzer und Crawler kommen von hier nicht weiter.',
        fix: 'Sinnvolle interne Links zu verwandten Seiten ergänzen.',
      },
      {
        id: 'one-inlink',
        label: 'Nur ein Inlink',
        test: (r) => r.inlinks <= 1 && r.depth !== 0,
        severity: 'notice',
        issue: 'Nur ein interner Inlink',
        description:
          'Die Seite erhält höchstens einen internen Link. Schwach verlinkte Seiten werden seltener gecrawlt und gelten als weniger wichtig.',
        fix: 'Die Seite zusätzlich aus thematisch passenden Seiten verlinken.',
      },
    ],
    columns: ['url', 'depth', 'inlinks', 'outlinks', 'externalOutlinks', 'indexability'],
  },
];

export const AREA_BY_ID = Object.fromEntries(AREAS.map((a) => [a.id, a])) as Record<AreaId, AreaDef>;

export function findFilter(area: AreaId, filterId: string): FilterDef | undefined {
  return AREA_BY_ID[area].filters.find((f) => f.id === filterId);
}

export const SEVERITY_LABEL: Record<Severity, { one: string; many: string }> = {
  error: { one: 'Fehler', many: 'Fehler' },
  warning: { one: 'Warnung', many: 'Warnungen' },
  notice: { one: 'Hinweis', many: 'Hinweise' },
};
