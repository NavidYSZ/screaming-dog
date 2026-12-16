import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseHtml } from '../server/parse.ts';
import { makeInternalCheck, normalizeUrl } from '../server/url.ts';

test('URL identity preserves query strings but strips fragments and default ports', () => {
  assert.equal(normalizeUrl('../faq?q=1#top', 'https://SHOP.example:443/docs/start'), 'https://shop.example/faq?q=1');
  assert.equal(normalizeUrl('mailto:test@example.org'), null);
  assert.equal(normalizeUrl('https://user@example.org/'), null);
});

test('subdomain scope uses a label boundary', () => {
  const internal = makeInternalCheck(['www.example.org'], true);
  assert.ok(internal('https://shop.example.org/'));
  assert.ok(!internal('https://otherexample.org/'));
  assert.ok(!makeInternalCheck(['example.org'], false)('https://shop.example.org/'));
});

test('canonical and language alternatives follow the document base URL', () => {
  const page = parseHtml(`<base href="/catalog/"><title>  Trail   shoes </title>
    <link rel="canonical" href="boots#top">
    <link rel="alternate" hreflang="de" href="../de/stiefel">
    <h1>Boots</h1><h1>Boots in stock</h1>`, 'https://shop.example/');
  assert.equal(page.title, 'Trail shoes');
  assert.equal(page.h1Count, 2);
  assert.equal(page.canonical, 'https://shop.example/catalog/boots');
  assert.deepEqual(page.hreflang, [{ lang: 'de', url: 'https://shop.example/de/stiefel' }]);
});

test('malformed structured data does not hide valid entities or link attributes', () => {
  const page = parseHtml(`<script type="application/ld+json">{"@type":"Product"}</script>
    <script type="application/ld+json">{bad}</script>
    <a rel="NOFOLLOW" href="/shoe"><img src="http://shop.example/p.jpg" alt="Boot"></a>`, 'https://shop.example/');
  assert.deepEqual(page.structuredTypes, ['Product']);
  assert.equal(page.structuredErrors, 1);
  assert.equal(page.links[0].nofollow, true);
  assert.equal(page.links[0].anchor, 'Boot');
  assert.equal(page.mixedContent, true);
});

test('crawl a mock shop, obey robots.txt and reopen the saved SQLite results', { timeout: 10000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'screaming-dog-test-'));
  const originalDir = process.env.SD_DATA_DIR;
  process.env.SD_DATA_DIR = dir;
  t.after(async () => {
    if (originalDir === undefined) delete process.env.SD_DATA_DIR;
    else process.env.SD_DATA_DIR = originalDir;
    await rm(dir, { recursive: true, force: true });
  });
  const { buildConfig, Crawler } = await import('../server/crawler.ts');
  const { CrawlStore } = await import('../server/store.ts');
  const hits = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const path = new URL(url).pathname;
    hits.push(path);
    if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /private\n');
    const pages = {
      '/': '<title>Shop</title><a href="/private">Private</a><a href="/lost">Sale</a><a href="/cart">Cart</a>',
      '/cart': '<meta name="robots" content="noindex"><title>Basket</title>',
    };
    return new Response(pages[path] ?? 'Missing', {
      status: pages[path] ? 200 : 404, headers: { 'Content-Type': 'text/html' },
    });
  });
  const config = buildConfig({ startUrl: 'https://shop.example/', crawlSitemaps: false, respectRobots: true });
  const store = CrawlStore.create('fixture', config);
  const crawler = new Crawler(store);
  try {
    await new Promise((resolve) => {
      crawler.onChange = () => { if (store.status !== 'running') resolve(); };
      crawler.start();
    });
    assert.equal(store.status, 'finished');
    assert.ok(!hits.includes('/private'));
  } finally {
    crawler.dispose();
    store.close();
  }
  const saved = CrawlStore.open('fixture');
  try {
    const findings = Object.fromEntries(saved.sync(0).rows.map(r => [new URL(r.url).pathname, r.indexabilityReason]));
    assert.deepEqual(findings, { '/': 'ok', '/private': 'blocked', '/lost': 'client-error', '/cart': 'noindex' });
  } finally {
    saved.close();
  }
});
