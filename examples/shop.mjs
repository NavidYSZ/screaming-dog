// Populate a standalone example database. This process exits before the web server starts.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { buildConfig, Crawler } from '../server/crawler.ts';
import { crawlExists, CrawlStore } from '../server/store.ts';

const id = 'shop-example-v1';
const origin = 'https://shop.example';
const pages = new Map([
  ['/', ['Wanderausrüstung', '<a href="/boots">Wanderschuhe</a> <a href="/bags">Rucksäcke</a> <a href="/sale">Sale</a> <a href="/cart">Warenkorb</a> <a href="/private">Konto</a>']],
  ['/boots', ['Wanderschuhe', '<a href="/boots/alpine">Alpine</a> <a href="/boots/ridge">Ridge</a> <a href="/size-chart">Größentabelle</a>']],
  ['/boots/alpine', ['Alpine', '<a href="/boots">Alle Wanderschuhe</a> <a href="/boots/alpine?color=blue">Blau</a>']],
  ['/boots/alpine?color=blue', ['Alpine', '<a href="/boots/alpine">Alle Farben</a>', '<link rel="canonical" href="/boots/alpine">']],
  ['/bags', ['Rucksäcke', '<a href="/bags/trek">Trek</a> <a href="/delivery">Versand</a>']],
  ['/bags/trek', ['Trek', '<a href="/bags">Alle Rucksäcke</a>']],
  ['/cart', ['Warenkorb', '<a href="/delivery">Versand</a>', '<meta name="robots" content="noindex">']],
  ['/delivery', ['Versand', '<a href="/">Zum Shop</a>']],
]);

if (crawlExists(id)) {
  console.log('The saved shop.example audit is already available.');
} else {
  const requests = [];
  const stub = mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, origin);
    const path = url.pathname + url.search;
    requests.push(path);
    if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /private\n');
    if (path === '/sale') return new Response(null, { status: 301, headers: { Location: '/boots' } });
    if (!pages.has(path)) return new Response('Not found', { status: 404 });
    const [title, content, meta = ''] = pages.get(path);
    const html = `<!doctype html><html lang="de"><head><title>${title} | Gipfelshop</title>${meta}</head>
      <body><h1>${title}</h1>${content}</body></html>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
  });
  const config = buildConfig({ startUrl: origin, crawlSitemaps: false, checkExternal: false });
  const store = CrawlStore.create(id, config);
  const crawler = new Crawler(store);
  try {
    await new Promise(resolve => {
      crawler.onChange = () => { if (store.status !== 'running') resolve(); };
      crawler.start();
    });
    assert.equal(store.status, 'finished');
    assert.ok(!requests.includes('/private'));
    const rows = store.sync(0).rows;
    const reasons = new Set(rows.map(r => r.indexabilityReason));
    for (const reason of ['ok', 'client-error', 'blocked', 'noindex', 'redirect', 'canonicalised']) {
      assert.ok(reasons.has(reason), reason);
    }
    console.log(`Sample audit saved with ${rows.length} URLs. Open shop.example under Letzte Crawls.`);
  } finally {
    crawler.dispose();
    store.close();
    stub.mock.restore();
  }
}
