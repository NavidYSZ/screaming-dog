-- Screaming Dog – verbindliches SQLite-Schema.
--
-- Eine Datei pro Crawl:  <Datenordner>/crawls/<crawlId>.db
--   → „Crawl löschen“ = Datei löschen, kein VACUUM, keine crawl_id-Spalten.
--
-- Grundsätze:
--   * Alles Schwere (Zeilen, Link-Kanten, Details, Sitemap-URLs) liegt hier, nicht im RAM.
--   * Spalten heißen wie die Felder in shared/types.ts, nur snake_case.
--   * Booleans als INTEGER 0/1, Listen/Objekte als JSON-Text, Zeiten als Epoch-ms.
--   * Text nie mit NUL-Zeichen speichern (vorher entfernen).
--   * Schema wird beim Anlegen einer Crawl-Datei einmal ausgeführt.

-- Genau eine Zeile: Stammdaten und Zustand des Crawls.
CREATE TABLE crawl (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  crawl_id       TEXT    NOT NULL,
  mode           TEXT    NOT NULL,              -- spider | list
  start_url      TEXT    NOT NULL,
  host           TEXT    NOT NULL,
  config         TEXT    NOT NULL,              -- JSON: bereinigte CrawlConfig
  status         TEXT    NOT NULL,              -- running | paused | finished | stopped
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER,
  elapsed_ms     INTEGER NOT NULL DEFAULT 0,    -- aktive Crawl-Zeit
  url_count      INTEGER NOT NULL DEFAULT 0,    -- fertig abgefragte URLs
  internal_count INTEGER NOT NULL DEFAULT 0,
  external_count INTEGER NOT NULL DEFAULT 0,
  sitemap_urls   INTEGER NOT NULL DEFAULT 0,
  limit_reached  INTEGER NOT NULL DEFAULT 0
);

-- Jede entdeckte URL, sofort bei Entdeckung angelegt (done = 0), bei Abschluss gefüllt (done = 1).
-- Die Warteschlange ist diese Tabelle: nächste URL = kleinste id mit done = 0
-- (IDs werden in Entdeckungsreihenfolge vergeben, das ist genau FIFO).
CREATE TABLE urls (
  id                     INTEGER PRIMARY KEY,           -- UrlRecord.id
  v                      INTEGER NOT NULL DEFAULT 0,    -- Versionszähler, 0 solange nicht fertig
  done                   INTEGER NOT NULL DEFAULT 0,
  url                    TEXT    NOT NULL UNIQUE,
  scope                  TEXT    NOT NULL,              -- internal | external
  kind                   TEXT    NOT NULL,              -- html | image | css | js | pdf | other

  status                 INTEGER NOT NULL DEFAULT 0,
  status_text            TEXT    NOT NULL DEFAULT '',
  blocked                INTEGER NOT NULL DEFAULT 0,
  content_type           TEXT    NOT NULL DEFAULT '',
  redirect_url           TEXT,
  size                   INTEGER NOT NULL DEFAULT 0,
  response_time          INTEGER NOT NULL DEFAULT 0,

  indexable              INTEGER NOT NULL DEFAULT 0,
  indexability_reason    TEXT    NOT NULL DEFAULT 'ok',

  title                  TEXT,
  title_count            INTEGER NOT NULL DEFAULT 0,
  meta_description       TEXT,
  meta_description_count INTEGER NOT NULL DEFAULT 0,
  h1                     TEXT    NOT NULL DEFAULT '[]', -- JSON string[]
  h1_count               INTEGER NOT NULL DEFAULT 0,
  h2                     TEXT    NOT NULL DEFAULT '[]', -- JSON string[]
  h2_count               INTEGER NOT NULL DEFAULT 0,
  meta_robots            TEXT,
  x_robots_tag           TEXT,
  canonical              TEXT,
  canonical_count        INTEGER NOT NULL DEFAULT 0,
  hreflang               TEXT    NOT NULL DEFAULT '[]', -- JSON HreflangEntry[]
  lang                   TEXT,
  word_count             INTEGER NOT NULL DEFAULT 0,
  hash                   TEXT    NOT NULL DEFAULT '',
  structured_types       TEXT    NOT NULL DEFAULT '[]', -- JSON string[]
  structured_errors      INTEGER NOT NULL DEFAULT 0,
  mixed_content          INTEGER NOT NULL DEFAULT 0,
  hsts                   INTEGER NOT NULL DEFAULT 0,

  depth                  INTEGER,                       -- NULL = nur über Sitemap gefunden
  inlinks                INTEGER NOT NULL DEFAULT 0,
  outlinks               INTEGER NOT NULL DEFAULT 0,
  external_outlinks      INTEGER NOT NULL DEFAULT 0,
  missing_alt_refs       INTEGER NOT NULL DEFAULT 0,
  in_sitemap             INTEGER NOT NULL DEFAULT 0
);

-- Warteschlange: wartende URLs in Entdeckungsreihenfolge.
CREATE INDEX urls_queue ON urls (id) WHERE done = 0;
-- Sync: fertige Zeilen nach Version.
CREATE INDEX urls_sync ON urls (v) WHERE done = 1;

-- Link-Kanten (pro Quellseite dedupliziert).
CREATE TABLE links (
  from_id  INTEGER NOT NULL,
  to_id    INTEGER NOT NULL,
  type     TEXT    NOT NULL,                    -- LinkType
  anchor   TEXT    NOT NULL DEFAULT '',
  alt      TEXT,                                -- nur img; NULL = Attribut fehlt
  nofollow INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX links_from ON links (from_id);
CREATE INDEX links_to   ON links (to_id);

-- Nur für die Detailansicht nötige, größere Daten je geparster Seite.
CREATE TABLE details (
  url_id  INTEGER PRIMARY KEY,
  headers TEXT NOT NULL DEFAULT '{}',           -- JSON Record<string,string>
  h1_all  TEXT NOT NULL DEFAULT '[]',           -- JSON string[]
  h2_all  TEXT NOT NULL DEFAULT '[]',           -- JSON string[]
  json_ld TEXT NOT NULL DEFAULT '[]'            -- JSON string[] (rohe Blöcke)
);

-- URLs aus XML-Sitemaps. Sie bekommen erst dann eine Zeile in urls, wenn alle
-- verlinkten Seiten abgearbeitet sind (portionsweise, in id-Reihenfolge).
CREATE TABLE sitemap (
  id  INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE
);
