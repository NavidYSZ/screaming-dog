/**
 * Definitionen der fünf lesenden Daten-Werkzeuge: Name, Anzeigename, Beschreibung für das Modell
 * und Parameter (reines JSON Schema). Eine Quelle für den Chat-Agent (pi-extension.ts) und den
 * MCP-Endpunkt (../mcp.ts); ausgeführt werden sie in tools.ts.
 *
 * Ohne Laufzeit-Importe: Pi lädt diese Datei mit seinem eigenen Loader.
 */
import type { ToolName } from './tools.ts';

export interface ToolDef {
  name: ToolName;
  /** Kurzer deutscher Titel für die Anzeige. */
  label: string;
  description: string;
  /** JSON Schema der Parameter. */
  parameters: { type: 'object'; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties: false };
}

const CRAWL_PARAM = {
  type: 'string',
  description:
    'ID eines gespeicherten Crawls (aus list_crawls), z. B. für Vorher-nachher-Vergleiche. Weglassen = der Crawl, der gerade in der App geöffnet ist.',
};

export const TOOL_DEFS: ToolDef[] = [
  {
    name: 'query',
    label: 'SQL-Abfrage',
    description:
      'Führt genau eine lesende SQL-Abfrage (SQLite, nur SELECT oder WITH) auf den Crawl-Daten aus. ' +
      'Sichten: crawled_urls (alle fertig abgefragten URLs) und pages (interne HTML-Seiten mit Status 200); ' +
      'Tabellen: links, details, sitemap, crawl. Beide Sichten haben zusätzlich die Spalte path (URL-Pfad ohne Query). ' +
      'Verfügbar sind außerdem der Operator REGEXP (JavaScript-Regex) und lower()/upper() mit Umlauten. ' +
      'Rückgabe: columns und rows (Zeilen als Arrays), höchstens 200 Zeilen; truncated = true heißt, es gab mehr. ' +
      'Texte über 300 Zeichen werden gekürzt. Zum Zählen COUNT(*) verwenden, nicht Zeilen abholen. ' +
      'Bei einem SQL-Fehler kommt die Fehlermeldung zurück: Abfrage korrigieren und erneut versuchen.',
    parameters: {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description: 'Genau eine SQLite-Anweisung, beginnend mit SELECT oder WITH. Mit LIMIT so wenig Zeilen wie nötig holen.',
        },
        crawl: CRAWL_PARAM,
      },
      required: ['sql'],
      additionalProperties: false,
    },
  },
  {
    name: 'issues',
    label: 'Issues ermitteln',
    description:
      'Ermittelt alle SEO-Issues mit Treffern – dieselben Prüfungen wie die Issue-Liste der App. Je Issue: ' +
      'id (<bereich>/<filter>, z. B. titles/duplicate; passt zum App-Link sd:view/<id>), area, label, ' +
      'severity (error, warning, notice), count (betroffene URLs), base (Anzahl URLs in der Basis des Bereichs), ' +
      'from (Sicht: pages oder crawled_urls) und where (SQL-Bedingung). ' +
      'SELECT id, url FROM <from> WHERE <where> liefert genau die betroffenen URLs. Sortiert nach Schweregrad, dann Anzahl.',
    parameters: { type: 'object', properties: { crawl: CRAWL_PARAM }, additionalProperties: false },
  },
  {
    name: 'crawl_overview',
    label: 'Crawl-Überblick',
    description:
      'Eckdaten eines Crawls: Start-URL, Status, Dauer, Zähler und ob das URL-Limit erreicht wurde; Verteilungen nach ' +
      'Statusklasse, Inhaltstyp (kind), Klicktiefe, Indexierbarkeit (indexability_reason) und Antwortzeit; ' +
      'die zehn größten Verzeichnisse (nach Seiten); Umfang der XML-Sitemaps.',
    parameters: { type: 'object', properties: { crawl: CRAWL_PARAM }, additionalProperties: false },
  },
  {
    name: 'url_report',
    label: 'URL-Bericht',
    description:
      'Alles zu einer URL: alle Spalten, Response-Header, alle H1/H2, JSON-LD-Blöcke (gekürzt), Weiterleitungskette ' +
      'sowie die 20 wichtigsten Inlinks und Outlinks mit Gesamtzahl und Aufteilung nach Link-Typ. ' +
      'Entweder url (absolut oder als Pfad wie /kategorie/seite) oder id angeben.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute URL oder Pfad relativ zur Start-URL des Crawls.' },
        id: { type: 'integer', description: 'ID der URL (Spalte id).' },
        crawl: CRAWL_PARAM,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_crawls',
    label: 'Crawls auflisten',
    description:
      'Listet die gespeicherten Crawls (ID, Host, Start-URL, Startzeit, Anzahl URLs, Status), neueste zuerst, ' +
      'und markiert den in der App geöffneten (open_in_app).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
];
