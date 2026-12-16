# Screaming Dog

[English](README.md) · [Mitmachen](CONTRIBUTING.md)

Nach `npm ci` kannst du mit `npm run demo` einen fiktiven Shop untersuchen.
Öffne [127.0.0.1:4401](http://127.0.0.1:4401) und wähle unter **Letzte Crawls**
den Eintrag **shop.example**. Suche nach den beiden defekten Links auf der
Seite für Wanderschuhe. Die Beispieldaten liegen getrennt unter `data/demo/`.
Für den Beispielcrawl wird keine externe Website aufgerufen.

SEO-Crawler im Stil von Screaming Frog, als lokale macOS-App. Crawlt eine Website (oder eine URL-Liste) und zeigt technische und inhaltliche Probleme: Statuscodes, Titles, Descriptions, Überschriften, Canonicals, Directives, Hreflang, Sitemaps, strukturierte Daten, Bilder, Links.

## Voraussetzungen

- macOS (gebaut und getestet auf macOS 26; Mindestversion im Bundle ist 13)
- Node.js 26 (damit getestet, aus Homebrew) – der Server nutzt das eingebaute SQLite und führt TypeScript direkt aus
- Zum Bauen der App: Xcode bzw. die Command Line Tools (`swiftc`)

## Starten

Als Mac-App (baut und öffnet `build/Screaming Dog.app`):

```bash
npm ci
npm run app
```

Im Browser, zum Entwickeln (Oberfläche auf `http://localhost:5173`, API auf Port 4400):

```bash
npm ci
npm run dev
```

## Agent

Unter „Agent“ im Seitenmenü beantwortet ein KI-Agent Fragen zum geöffneten Crawl. Er fragt die Crawl-Datenbank selbst ab (nur lesend) und verlinkt in seinen Antworten auf Ansichten und URLs in der App.

- Unterbau ist der lokal installierte Pi-Agent (`pi`, npm-Paket `@earendil-works/pi-coding-agent`, getestet mit 1.5.0). Der Server steuert ihn als Kindprozess; ohne Pi ist der Agent nicht verfügbar, der Rest der App läuft normal.
- Anbieter und Zugangsdaten verwaltet Pi (`pi` im Terminal starten, `/login`). In der App wählst du unter Einstellungen → Agent Anbieter, Modell und Denk-Tiefe.
- Der Agent hat genau fünf Werkzeuge: SQL-Abfrage, Issue-Liste, Crawl-Überblick, URL-Bericht, Liste der Crawls. Shell- und Datei-Werkzeuge von Pi sind abgeschaltet.
- Chats liegen im Datenordner unter `agent/` und lassen sich nach einem Neustart fortsetzen.
- Vorgaben für sein Verhalten stehen in `server/agent/system-prompt.md`.

## MCP

Andere Agents (Claude Code, Codex …) erreichen Screaming Dog über einen MCP-Endpunkt: Sie lesen die gespeicherten Crawls und können selbst Crawls starten. Ein so gestarteter Crawl läuft in der App im Hintergrund, die Ansicht wechselt nicht.

- Adresse in der Mac-App: `http://127.0.0.1:47610/mcp`, bei `npm run dev` bzw. `npm start`: `http://127.0.0.1:4400/mcp`
- Die App (bzw. der Server) muss dafür laufen. Erreichbar nur von diesem Rechner, ohne Anmeldung (Streamable HTTP, MCP-Versionen 2024-11-05 bis 2026-07-28).
- Werkzeuge: `list_crawls`, `crawl_overview`, `issues`, `url_report`, `query` (lesend, dieselben wie beim Agent) sowie `start_crawl`, `crawl_status`, `stop_crawl`.

Eintragen in Claude Code (`--scope user` für alle Projekte):

```bash
claude mcp add --transport http screaming-dog http://127.0.0.1:47610/mcp
```

Eintragen in Codex:

```bash
codex mcp add screaming-dog --url http://127.0.0.1:47610/mcp
```

## Aufbau

| Teil | Ort | Aufgabe |
|---|---|---|
| Server | `server/` | Crawler-Engine, HTML-Auswertung, API (Hono), SQLite-Zugriff |
| Vertrag | `shared/types.ts` | Datentypen und API-Übersicht für Server und Oberfläche |
| Schema | `server/schema.sql` | SQLite-Schema, eine Datei pro Crawl |
| Oberfläche | `web/` | React-App; hält die Tabellenzeilen im Speicher und filtert, sortiert und zählt selbst |
| Agent | `server/agent/` | Pi-Anbindung, Daten-Werkzeuge, Chat-Speicherung, Systemprompt |
| MCP | `server/mcp.ts`, `server/mcp-runner.ts` | MCP-Endpunkt für andere Agents; Abfragen laufen in einem eigenen Prozess mit Zeitlimit |
| Mac-App | `macos/main.swift`, `scripts/build-mac-app.sh` | Natives Fenster (WKWebView), startet den Server als Kindprozess |

Die App bringt kein eigenes Node mit, sondern benutzt das installierte (Pfad wird beim Bauen gemerkt; Fallbacks: `/opt/homebrew/bin/node`, `/usr/local/bin/node`).

## Daten

Jeder Crawl ist eine eigene SQLite-Datei:

- Mac-App: `~/Library/Application Support/Screaming Dog/crawls/<id>.db`
- `npm run dev` / `npm start`: `./data/crawls/<id>.db` (per `SD_DATA_DIR` änderbar)

Zeilen, Link-Kanten, Details und Sitemap-URLs liegen laufend auf der Platte. Wird die App mitten im Crawl beendet, steht der Crawl danach als „Pausiert“ unter „Crawls“ und lässt sich fortsetzen. Die Ansicht „Crawls“ (Knopf oben rechts) zeigt alle gespeicherten Crawls; ältere lassen sich auch öffnen, während ein anderer läuft. Die Dateien lassen sich mit jedem SQLite-Werkzeug öffnen, zum Beispiel:

```bash
sqlite3 "$HOME/Library/Application Support/Screaming Dog/crawls/<id>.db" "select url, status, title from urls where done = 1 limit 20"
```

## Grenzen

- Kein JavaScript-Rendering: bewertet wird das ausgelieferte HTML.
- Höchstens 100.000 URLs pro Crawl, weil die Oberfläche alle Tabellenzeilen im Fenster hält.
- Das URL-Limit zählt Seiten, Bilder, CSS/JS und externe Links zusammen.

## Lizenz

Screaming Dog steht unter der [MIT-Lizenz](LICENSE). Angaben zu den verwendeten Symbolen findest du in den [Hinweisen zu Drittanbietern](THIRD_PARTY_NOTICES.md).
