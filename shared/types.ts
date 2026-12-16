/**
 * Screaming Dog – verbindlicher Datenvertrag zwischen Server (server/) und WebApp (web/).
 *
 * Regeln:
 * - Nur Typen und reine Konstanten, kein Laufzeit-Code mit Abhängigkeiten.
 * - Kein `enum`, keine Namespaces (Node führt TypeScript per Type-Stripping aus).
 * - Importe immer mit `.ts`-Endung und `import type` für Typen.
 * - Änderungen an dieser Datei nur additiv und nur, wenn es zwingend nötig ist.
 */

// ───────────────────────────── Crawl-Konfiguration ─────────────────────────────

export type CrawlMode = 'spider' | 'list';

export interface CrawlConfig {
  /** 'spider' = von startUrl aus Links folgen, 'list' = nur listUrls prüfen. */
  mode: CrawlMode;
  /** Start-URL (Spider-Modus). Ohne Schema ergänzt der Server https://. */
  startUrl: string;
  /** URL-Liste (Listen-Modus), eine URL pro Eintrag. */
  listUrls: string[];
  /** Obergrenze für die Gesamtzahl erfasster URLs (intern + extern). */
  maxUrls: number;
  /** Maximale Klicktiefe ab Start-URL, null = unbegrenzt. */
  maxDepth: number | null;
  /** Parallele Anfragen. */
  concurrency: number;
  /** Optionale Drossel in URLs pro Sekunde, null = keine. */
  maxUrlsPerSecond: number | null;
  userAgent: string;
  respectRobots: boolean;
  /** Internen nofollow-Links folgen. */
  followNofollow: boolean;
  /** Subdomains der Start-Domain als intern behandeln. */
  crawlSubdomains: boolean;
  /** Externe Links per Statusabfrage prüfen. */
  checkExternal: boolean;
  /** Bilder erfassen und prüfen. */
  checkImages: boolean;
  /** CSS- und JS-Dateien erfassen und prüfen. */
  checkResources: boolean;
  /** XML-Sitemaps (robots.txt + /sitemap.xml) finden und deren URLs mitcrawlen. */
  crawlSitemaps: boolean;
  /** Regex-Muster: nur interne URLs crawlen, die mindestens eines treffen (leer = alle). */
  include: string[];
  /** Regex-Muster: interne URLs, die eines treffen, komplett ignorieren. */
  exclude: string[];
  timeoutMs: number;
}

export const USER_AGENTS: { id: string; label: string; value: string }[] = [
  {
    id: 'dog',
    label: 'Screaming Dog',
    value: 'Mozilla/5.0 (compatible; ScreamingDog/0.1; SEO crawler)',
  },
  {
    id: 'googlebot-mobile',
    label: 'Googlebot Smartphone',
    value:
      'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  },
  {
    id: 'googlebot-desktop',
    label: 'Googlebot Desktop',
    value:
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/141.0.0.0 Safari/537.36',
  },
  {
    id: 'bingbot',
    label: 'Bingbot',
    value:
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/141.0.0.0 Safari/537.36',
  },
  {
    id: 'chrome',
    label: 'Chrome (Desktop)',
    value:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  },
];

export const DEFAULT_CONFIG: CrawlConfig = {
  mode: 'spider',
  startUrl: '',
  listUrls: [],
  maxUrls: 10000,
  maxDepth: null,
  concurrency: 5,
  maxUrlsPerSecond: null,
  userAgent: USER_AGENTS[0].value,
  respectRobots: true,
  followNofollow: false,
  crawlSubdomains: false,
  checkExternal: true,
  checkImages: true,
  checkResources: true,
  crawlSitemaps: true,
  include: [],
  exclude: [],
  timeoutMs: 20000,
};

/** Harte Obergrenze für maxUrls (Speicher: der Browser hält alle Zeilen im RAM; der Server speichert in SQLite). */
export const MAX_URLS_HARD_LIMIT = 100000;

// ───────────────────────────────── URL-Datensatz ────────────────────────────────

export type Scope = 'internal' | 'external';

/** Grobe Inhaltsklasse, abgeleitet aus Content-Type (Fallback: Dateiendung). */
export type Kind = 'html' | 'image' | 'css' | 'js' | 'pdf' | 'other';

/**
 * Warum eine URL (nicht) indexierbar ist.
 * 'ok' = indexierbar. Reihenfolge der Prüfung im Server:
 * blocked → no-response → redirect → client-error → server-error → noindex → canonicalised → ok
 */
export type IndexabilityReason =
  | 'ok'
  | 'blocked'
  | 'no-response'
  | 'redirect'
  | 'client-error'
  | 'server-error'
  | 'noindex'
  | 'canonicalised';

export interface HreflangEntry {
  lang: string;
  url: string;
}

/**
 * Eine gecrawlte URL = eine Tabellenzeile. Der Client hält ALLE Zeilen im Speicher,
 * deshalb bleibt der Datensatz flach und kompakt (Link-Kanten liegen nur im Server).
 * Nur fertig abgefragte URLs werden an den Client gesendet.
 */
export interface UrlRecord {
  /** Fortlaufende ID, stabil innerhalb eines Crawls (= Crawl-Reihenfolge der Entdeckung). */
  id: number;
  /** Versionszähler der letzten Änderung, siehe SyncResponse. */
  v: number;
  /** Normalisierte absolute URL (ohne Fragment). */
  url: string;
  scope: Scope;
  kind: Kind;

  // Antwort
  /** HTTP-Status; 0 = keine Antwort (Timeout, DNS, TLS …) oder durch robots.txt blockiert. */
  status: number;
  /** Reason-Phrase bzw. Fehlertext, z. B. 'OK', 'Not Found', 'Timeout', 'Blocked by robots.txt'. */
  statusText: string;
  /** true, wenn die URL wegen robots.txt nicht abgerufen wurde. */
  blocked: boolean;
  /** Roher Content-Type-Header ('' wenn unbekannt). */
  contentType: string;
  /** Absolutes Ziel bei 3xx (Location) oder Meta-Refresh, sonst null. */
  redirectUrl: string | null;
  /** Bytes des (dekomprimierten) Bodys bzw. Content-Length; 0 wenn unbekannt. */
  size: number;
  /** Millisekunden bis zum Eintreffen der Response-Header. */
  responseTime: number;

  // Indexierbarkeit
  indexable: boolean;
  indexabilityReason: IndexabilityReason;

  // On-Page (nur intern + HTML + geparst; sonst null / leere Werte)
  title: string | null;
  /** Anzahl <title>-Elemente im <head>. */
  titleCount: number;
  metaDescription: string | null;
  metaDescriptionCount: number;
  /** Die ersten zwei H1-Texte. */
  h1: string[];
  h1Count: number;
  /** Die ersten zwei H2-Texte. */
  h2: string[];
  h2Count: number;
  /** Inhalt von <meta name="robots">, kleingeschrieben; null wenn nicht vorhanden. */
  metaRobots: string | null;
  /** X-Robots-Tag-Header, kleingeschrieben; null wenn nicht vorhanden. */
  xRobotsTag: string | null;
  /** Erstes rel=canonical (absolut, normalisiert); null wenn nicht vorhanden. */
  canonical: string | null;
  canonicalCount: number;
  hreflang: HreflangEntry[];
  /** <html lang="…">. */
  lang: string | null;
  wordCount: number;
  /** Hash des normalisierten sichtbaren Textes (exakte Duplikate); '' wenn nicht geparst. */
  hash: string;
  /** Schema.org-Typen aus JSON-LD und Microdata, dedupliziert. */
  structuredTypes: string[];
  /** Anzahl JSON-LD-Blöcke, die nicht parsebar waren. */
  structuredErrors: number;
  /** HTTPS-Seite lädt HTTP-Ressourcen (img, script, stylesheet, iframe). */
  mixedContent: boolean;
  /** Strict-Transport-Security-Header vorhanden. */
  hsts: boolean;

  // Struktur & Links
  /** Klicktiefe ab Start-URL; null = nur über Sitemap gefunden (nicht verlinkt). */
  depth: number | null;
  /** Anzahl unterschiedlicher Quellseiten, die per a/img/css/js/iframe hierher verweisen. */
  inlinks: number;
  /** Anzahl unterschiedlicher interner Ziele (Typ 'a') dieser Seite. */
  outlinks: number;
  /** Anzahl unterschiedlicher externer Ziele (Typ 'a') dieser Seite. */
  externalOutlinks: number;
  /** Nur Bild-URLs: Anzahl Einbindungen ohne Alt-Text (Attribut fehlt oder leer). */
  missingAltRefs: number;
  /** URL steht in einer gefundenen XML-Sitemap. */
  inSitemap: boolean;
}

// ───────────────────────────────── Crawl-Zustand ────────────────────────────────

export type CrawlStatus = 'idle' | 'running' | 'paused' | 'finished' | 'stopped';

export interface CrawlStats {
  /** Fertig abgefragte URLs (= Anzahl Zeilen beim Client). */
  crawled: number;
  /** Noch wartende + gerade laufende URLs. */
  queued: number;
  internal: number;
  external: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** Aktive Crawl-Zeit in ms (Pausen zählen nicht mit). */
  elapsedMs: number;
  /** Gleitender Durchschnitt der letzten Sekunden. */
  urlsPerSecond: number;
  /** Anzahl URLs aus gefundenen XML-Sitemaps (0 = keine Sitemap gefunden / deaktiviert). */
  sitemapUrls: number;
  /** maxUrls wurde erreicht, weitere Entdeckungen wurden verworfen. */
  limitReached: boolean;
}

/**
 * GET /api/sync?since=<version>&crawl=<crawlId>
 * Der Client pollt. Er schickt die höchste Version, die er kennt, und die ID des Crawls,
 * den er im Speicher hat. Antwort enthält alle Zeilen mit v > since (aufsteigend nach v).
 */
export interface SyncResponse {
  /** ID des in der App geöffneten Crawls, null = keiner geöffnet. Alle Felder bis `reset` gelten für ihn. */
  crawlId: string | null;
  status: CrawlStatus;
  config: CrawlConfig | null;
  stats: CrawlStats;
  /** Höchste Version in dieser Antwort; als neues `since` verwenden. */
  version: number;
  rows: UrlRecord[];
  /** true = es gibt noch mehr Zeilen, sofort erneut abfragen. */
  more: boolean;
  /** true = Client hat einen anderen Crawl im Speicher und muss seinen Store vorher leeren. */
  reset: boolean;
  /**
   * Zähler des Servers. Er ändert sich, sobald sich die Liste der gespeicherten Crawls ändert
   * (Start, Ende, Stopp, Pause, Fortsetzen, Löschen – auch per MCP). Die Oberfläche lädt
   * GET /api/crawls dann neu. Nur auf Ungleichheit prüfen; der Startwert ist beliebig.
   */
  crawlsRev: number;
  /** Crawl, der gerade läuft, aber nicht der geöffnete ist (z. B. per MCP gestartet); sonst null. */
  background: BackgroundCrawl | null;
}

export interface BackgroundCrawl {
  crawlId: string;
  host: string;
  /** Fertig abgefragte URLs. */
  crawled: number;
  /** Noch wartende + gerade laufende URLs. */
  queued: number;
}

/** Maximale Zeilen pro Sync-Antwort. */
export const SYNC_PAGE_SIZE = 5000;

// ───────────────────────────────── URL-Details ──────────────────────────────────

export type LinkType = 'a' | 'img' | 'css' | 'js' | 'iframe' | 'canonical' | 'hreflang' | 'redirect';

/** Eine Link-Kante aus Sicht der Detailansicht (Gegenstelle = die jeweils andere URL). */
export interface LinkRow {
  /** ID der Gegenstelle (bei Inlinks die Quelle, bei Outlinks das Ziel). */
  id: number;
  url: string;
  scope: Scope;
  type: LinkType;
  /** Ankertext (bei img: leer, bei hreflang: der Sprachcode, bei canonical/redirect: leer). */
  anchor: string;
  /** Nur img: Alt-Text; null = Attribut fehlt. */
  alt: string | null;
  nofollow: boolean;
  /** Status der Gegenstelle; null = noch nicht abgefragt. */
  status: number | null;
}

export interface RedirectHop {
  url: string;
  status: number | null;
}

/** GET /api/url/:id */
export interface UrlDetail {
  /** Auch für noch nicht abgefragte URLs verfügbar; dann ist `record.v === 0`. */
  record: UrlRecord;
  /** Response-Header (Namen kleingeschrieben). */
  headers: Record<string, string>;
  /** Alle H1/H2 der Seite (max. 20). */
  h1All: string[];
  h2All: string[];
  /** Rohe JSON-LD-Blöcke (gekürzt auf max. 20 kB je Block). */
  jsonLd: string[];
  /** Weiterleitungskette ab dieser URL inkl. Endziel; leer wenn keine Weiterleitung. */
  redirectChain: RedirectHop[];
  inlinks: LinkRow[];
  outlinks: LinkRow[];
  /** Gesamtzahl (Listen sind auf DETAIL_LINK_LIMIT gekürzt). */
  inlinksTotal: number;
  outlinksTotal: number;
}

export const DETAIL_LINK_LIMIT = 2000;

// ─────────────────────────────── Gespeicherte Crawls ────────────────────────────

/**
 * GET /api/crawls – ein gespeicherter Crawl in der Liste „Crawls“.
 * Enthalten sind alle Crawls mit mindestens einer abgefragten URL, dazu der laufende und der geöffnete.
 */
export interface SavedCrawl {
  id: string;
  mode: CrawlMode;
  startUrl: string;
  host: string;
  startedAt: number;
  /** Ende des Crawls; bei laufendem oder pausiertem Crawl der Zeitpunkt der Abfrage. */
  finishedAt: number;
  /** Fertig abgefragte URLs (intern + extern). */
  urlCount: number;
  status: CrawlStatus;
  internalCount: number;
  externalCount: number;
  /** Noch wartende URLs; nur bei laufendem oder pausiertem Crawl größer 0. */
  queued: number;
  /** Aktive Crawl-Zeit in ms (Pausen zählen nicht mit). */
  elapsedMs: number;
  /** URL-Limit, mit dem der Crawl gestartet wurde. */
  maxUrls: number;
  limitReached: boolean;
  /** Größe der Crawl-Datei auf der Platte in Bytes (inkl. -wal). */
  sizeBytes: number;
  /** true = dieser Crawl ist gerade in der App geöffnet. */
  open: boolean;
}

/** Fehlerantwort aller Endpunkte (HTTP 4xx/5xx). */
export interface ApiError {
  error: string;
}

/*
 * Zwei Rollen, die meistens derselbe Crawl sind, aber getrennt sein können:
 *
 *   geöffneter Crawl – den zeigt die Oberfläche. Auf ihn beziehen sich /api/sync, /api/url,
 *                      der Export und „der Crawl in der App“ bei Agent und MCP.
 *   aktiver Crawl    – an dem arbeitet der Crawler. Es läuft immer höchstens einer.
 *
 * Ein laufender Crawl arbeitet weiter, wenn ein anderer Crawl geöffnet oder die Ansicht geschlossen
 * wird (SyncResponse.background meldet ihn dann). Ein per MCP gestarteter Crawl wird nicht geöffnet.
 *
 * API-Übersicht (JSON):
 *
 *   GET    /api/sync?since=&crawl=        → SyncResponse       (geöffneter Crawl)
 *   POST   /api/crawl/start   {config}    → { crawlId }        (startet und öffnet den Crawl; 409, wenn irgendein Crawl läuft.
 *                                                               Ein pausierter blockiert nicht, er bleibt pausiert gespeichert.)
 *   POST   /api/crawl/pause               → { ok: true }       (geöffneter Crawl; 409, wenn er nicht läuft)
 *   POST   /api/crawl/resume              → { ok: true }       (geöffneter, pausierter Crawl; 409, wenn ein anderer Crawl läuft)
 *   POST   /api/crawl/stop                → { ok: true }       (geöffneter Crawl, laufend oder pausiert; die Daten bleiben)
 *   POST   /api/crawl/clear               → { ok: true }       (schließt nur die Ansicht, jederzeit; ein laufender Crawl arbeitet weiter)
 *   GET    /api/url/:id                   → UrlDetail          (geöffneter Crawl)
 *   GET    /api/export/links.csv?sep=;    → CSV-Stream aller Link-Kanten (geöffneter Crawl)
 *   GET    /api/crawls                    → SavedCrawl[]       (neueste zuerst)
 *   POST   /api/crawls/:id/load           → { ok: true }       (öffnet den Crawl, jederzeit; ein laufender arbeitet weiter)
 *   DELETE /api/crawls/:id                → { ok: true }       (409, wenn dieser Crawl läuft; ist er geöffnet, schließt die Ansicht)
 *   GET    /api/mcp                       → McpInfo
 *   POST   /mcp                           → MCP-Endpunkt (JSON-RPC), siehe Abschnitt „MCP“
 *
 * Alle Anfragen müssen an localhost, 127.0.0.1 oder [::1] gerichtet sein (Host-Header); ein
 * Origin-Header muss ebenfalls dorthin zeigen. Alles andere beantwortet der Server mit 403.
 */

// ───────────────────────────────────── Agent ────────────────────────────────────
//
// Der Agent ist ein Chat-Assistent, der die Crawl-Daten per Werkzeug abfragt.
// Unterbau ist der lokal installierte Pi-Agent (`pi --mode rpc`), den der Server als
// Kindprozess steuert. Anbieter, Modelle und Zugangsdaten kommen aus Pi.

export type AgentThinking = 'off' | 'low' | 'medium' | 'high';

export interface AgentSettings {
  /** Pi-Anbieter, z. B. 'deepseek' oder 'openrouter'. */
  provider: string;
  /** Modell-ID beim Anbieter, z. B. 'deepseek-flash'. */
  model: string;
  thinking: AgentThinking;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  thinking: 'low',
};

export interface AgentModel {
  provider: string;
  id: string;
  /** Kontextfenster in Tokens (0 = unbekannt). */
  contextWindow: number;
  /** Modell unterstützt Thinking-Stufen. */
  thinking: boolean;
}

/** GET /api/agent/status */
export interface AgentStatus {
  /** Pi wurde gefunden und lässt sich starten. */
  available: boolean;
  version: string | null;
  /** Pfad zur gefundenen Pi-Installation. */
  path: string | null;
  /** Deutscher Hinweis, wenn nicht verfügbar (z. B. „Pi ist nicht installiert …“). */
  error: string | null;
  /** Nur Modelle von Anbietern, für die in Pi Zugangsdaten hinterlegt sind. */
  models: AgentModel[];
  settings: AgentSettings;
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Crawl, auf den sich die letzte Nachricht bezog. */
  crawlId: string | null;
  crawlHost: string | null;
  /** Der Agent arbeitet gerade an einer Antwort. */
  running: boolean;
}

/** Namen der Daten-Werkzeuge des Agents. */
export type AgentToolName = 'query' | 'issues' | 'crawl_overview' | 'url_report' | 'list_crawls';

export interface ChatTextPart {
  type: 'text';
  text: string;
}

export interface ChatToolPart {
  type: 'tool';
  id: string;
  name: AgentToolName | string;
  /** Kurzer deutscher Titel für die Anzeige, z. B. „SQL-Abfrage“. */
  title: string;
  /** Argumente des Aufrufs (bei `query`: { sql, crawl? }). */
  input: unknown;
  status: 'running' | 'done' | 'error';
  /** Einzeiler zum Ergebnis, z. B. „23 Zeilen“ oder die Fehlermeldung. */
  summary: string;
  /** Gekürzte Ergebnis-Vorschau als Text (max. ca. 4 kB), '' solange es läuft. */
  output: string;
}

export type ChatPart = ChatTextPart | ChatToolPart;

/**
 * Eine Nachricht im Chat. Eine Assistenten-Nachricht umfasst die ganze Antwort auf eine
 * Nutzer-Nachricht: Text und Werkzeug-Aufrufe in der Reihenfolge, in der sie entstanden.
 */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: ChatPart[];
  createdAt: number;
  /** Nur Assistent: verwendetes Modell als 'anbieter/modell'. */
  model: string | null;
  /** Nur Assistent: Fehlertext, wenn die Antwort scheiterte. */
  error: string | null;
  /** Nur Assistent: vom Nutzer abgebrochen. */
  aborted: boolean;
}

/** GET /api/agent/chats/:id – enthält bei laufender Antwort deren aktuellen Zwischenstand. */
export interface ChatDetail {
  chat: ChatSummary;
  messages: ChatMessage[];
}

/** Was der Nutzer gerade in der App sieht; der Server ergänzt die Crawl-Daten selbst. */
export interface AgentUiContext {
  /** Aktive Ansicht, z. B. 'overview', 'issues', 'titles'. */
  view: string;
  /** Aktiver Filter der Ansicht oder null. */
  filter: string | null;
  /** In der Tabelle ausgewählte URL oder null. */
  selectedUrlId: number | null;
}

/** POST /api/agent/chats/:id/messages */
export interface SendMessageRequest {
  text: string;
  context: AgentUiContext;
}

/**
 * Antwort von POST /api/agent/chats/:id/messages: NDJSON, ein Ereignis je Zeile.
 * Der Client baut die Assistenten-Nachricht daraus auf: `text` hängt an den letzten
 * Text-Teil an (oder beginnt einen neuen, wenn zuletzt ein Werkzeug kam).
 */
export type AgentStreamEvent =
  | { type: 'start'; userMessage: ChatMessage; assistantMessage: ChatMessage }
  | { type: 'text'; delta: string }
  /** Das Modell denkt nach (ohne sichtbaren Text). */
  | { type: 'thinking'; active: boolean }
  | { type: 'tool_start'; part: ChatToolPart }
  | { type: 'tool_end'; id: string; status: 'done' | 'error'; summary: string; output: string }
  /** Der Chat hat (beim ersten Austausch) seinen Titel bekommen. */
  | { type: 'title'; title: string }
  | { type: 'error'; message: string }
  | { type: 'done'; aborted: boolean };

/*
 * Agent-API (alles unter /api/agent):
 *
 *   GET    /status                    → AgentStatus
 *   PUT    /settings   AgentSettings  → AgentSettings      (gilt ab der nächsten Nachricht)
 *   GET    /chats                     → ChatSummary[]      (zuletzt geänderte zuerst)
 *   POST   /chats                     → ChatSummary        (neuer, leerer Chat mit Titel „Neuer Chat“)
 *   GET    /chats/:id                 → ChatDetail
 *   PATCH  /chats/:id  { title }      → ChatSummary
 *   DELETE /chats/:id                 → { ok: true }       (bricht eine laufende Antwort ab)
 *   POST   /chats/:id/messages  SendMessageRequest → NDJSON-Stream von AgentStreamEvent
 *                                                          (409, wenn der Chat gerade antwortet)
 *   POST   /chats/:id/abort           → { ok: true }
 *   GET    /context                   → { crawlId: string | null }   (intern, für die Pi-Erweiterung)
 *
 * Links in Antworten, die die Oberfläche als App-Sprungmarken behandelt:
 *   sd:view/<bereich>            z. B. sd:view/titles            → Bereich öffnen (Filter „Alle“)
 *   sd:view/<bereich>/<filter>   z. B. sd:view/titles/duplicate  → Bereich mit Filter öffnen
 *   https://…                    Adresse aus dem geöffneten Crawl → URL auswählen (Detailpanel).
 *                                Die Oberfläche schlägt die Adresse selbst nach; alles andere
 *                                bleibt ein normaler externer Link.
 *   sd:url/<id>                  nur noch aus Kompatibilität: URL über ihre ID auswählen.
 *                                Der Agent verwendet das nicht mehr, weil Modelle IDs verwechseln.
 */

// ───────────────────────────────────── MCP ──────────────────────────────────────

/*
 * Screaming Dog stellt seine Daten anderen Agents über das Model Context Protocol bereit:
 * POST /mcp auf dem Server der App (Streamable HTTP, zustandslos, Antworten als JSON).
 * Der Endpunkt ist erreichbar, solange die App (oder `npm run dev` / `npm start`) läuft.
 *
 * Werkzeuge: die fünf lesenden Werkzeuge des Chat-Agents (gleiche Definition, gleicher Code)
 * und drei zum Steuern eines Crawls.
 *
 *   list_crawls, crawl_overview, issues, url_report, query      – nur lesend
 *   start_crawl    – startet einen Crawl im Hintergrund, kommt sofort mit der Crawl-ID zurück
 *   crawl_status   – Fortschritt; wartet mit wait_seconds bis zum Ende (höchstens 50 s je Aufruf)
 *   stop_crawl     – beendet den laufenden Crawl, die Daten bleiben
 *
 * Ohne `crawl` meinen die lesenden Werkzeuge den in der App geöffneten Crawl; crawl_status und
 * stop_crawl meinen den laufenden Crawl.
 */

export type McpToolName = AgentToolName | 'start_crawl' | 'crawl_status' | 'stop_crawl';

export interface McpToolInfo {
  name: McpToolName;
  /** Kurzer deutscher Name, z. B. „SQL-Abfrage“. */
  title: string;
  /** Ein Satz für die Anzeige in den Einstellungen (nicht die lange Beschreibung für Modelle). */
  summary: string;
  /** true = liest nur; false = startet oder beendet einen Crawl. */
  readOnly: boolean;
}

/** GET /api/mcp – für den Reiter „MCP“ in den Einstellungen. */
export interface McpInfo {
  /** Name, unter dem sich der Server meldet und der in den Einrichtungsbefehlen steht. */
  name: string;
  /** Adresse des Endpunkts, z. B. http://127.0.0.1:47610/mcp */
  url: string;
  tools: McpToolInfo[];
}
