# Screaming Dog

[Deutsch](README.de.md) · [Run locally](#run-locally) · [MCP tools](#connect-an-mcp-client) · [Contribute](CONTRIBUTING.md)

Screaming Dog is a local SEO crawler for macOS and the browser. Use it as an
alternative to Screaming Frog for audits of server-delivered HTML. Start with
a website or paste a list of URLs. Each crawl gets its own SQLite database,
so you can reopen an audit, inspect individual pages and export findings.

The interface is in German. The crawler works without an AI account. JavaScript
rendering is outside the current scope.

## What you can check

| Question | What to inspect |
| --- | --- |
| Which links break after a migration? | Status codes, redirect targets, source pages and link text |
| Which pages can be indexed? | Robots rules, noindex directives, canonicals and sitemap coverage |
| What changed on a page? | Titles, descriptions, headings, language alternatives and structured data |
| Where do resources fail? | Images, missing alt text, mixed content and response times |

## Run locally

Use Node.js 26 and npm. The server uses Node’s built-in SQLite and TypeScript
support. To run the browser version on macOS or Linux, open a terminal and run

```sh
git clone https://github.com/NavidYSZ/screaming-dog.git
cd screaming-dog
npm ci
npm run build
npm start
```

Open [127.0.0.1:4400](http://127.0.0.1:4400). On a Mac with Xcode or its
command line tools installed, you can instead run `npm run app` after
`npm ci`. That command builds and opens the native wrapper. Keep Node
installed. The app uses your local Node runtime.

### First audit

1. Choose **Website** to follow links or **Liste** to check a fixed set of URLs.
2. Open **Einstellungen** and start with a small URL limit. Leave robots.txt
   enabled and disable external link checks if you only want your own site.
3. Start the crawl. Inspect a broken URL to find the page linking to it.
   Reopen saved audits under **Crawls**.

Only crawl sites you have permission to audit. Set concurrency and rate
limits to suit the server. The hard limit is 100,000 URLs per crawl, including
assets and external links. The interface holds the results table in memory.

### Try an audit without contacting a website

After `npm ci`, run `npm run demo`. Open [127.0.0.1:4401](http://127.0.0.1:4401)
and select **shop.example** under **Letzte Crawls**. The sample uses the
real crawler and local mock responses. Its database lives under `data/demo/`.

Click **Fehler** to find the two broken links on the boots page. Trace
`/boots/ridge` and `/size-chart` to their source. Then check the redirect
from `/sale` and compare the noindex cart with the canonicalised product
variant. The [shop fixture](examples/shop.mjs) contains all the sample
pages. Run `npm test` for the [automated checks](tests/crawler.test.mjs).

## Connect an MCP client

The built-in MCP endpoint lets a local client list crawls, inspect issues,
query saved results and start or stop crawls. The server needs to be running.
For Codex, choose the command that matches how you run Screaming Dog.

```sh
# Browser version
codex mcp add screaming-dog --url http://127.0.0.1:4400/mcp

# Native macOS app
codex mcp add screaming-dog --url http://127.0.0.1:47610/mcp
```

The endpoint listens on loopback without a sign-in. Only connect trusted
local clients. Keep the port private. The separate in-app assistant requires
a local Pi installation. When you use an AI provider, relevant crawl data
may be sent to that provider. See the [German setup guide](README.de.md#agent).

## Data and development

Browser builds save files under `data/crawls/` by default. Set `SD_DATA_DIR`
to change the data directory. The Mac app uses
`~/Library/Application Support/Screaming Dog/crawls/`. Treat databases,
chat histories and exports as private.

The [crawler](server/crawler.ts) schedules requests, the [parser](server/parse.ts)
extracts page signals, and [SQLite](server/schema.sql) stores the results.
The [React interface](web/src) and [Swift app](macos/main.swift) use the
same server. See [Contributing](CONTRIBUTING.md) to run checks or report a bug.

Maintained by [NavidYSZ](https://github.com/NavidYSZ).
Screaming Dog is an independent project with no affiliation to Screaming Frog.

## License

Screaming Dog is available under the [MIT License](LICENSE). See the
[third-party notices](THIRD_PARTY_NOTICES.md) for icon credits.
