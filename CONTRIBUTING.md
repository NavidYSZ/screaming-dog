# Contributing to Screaming Dog

English and German reports are welcome. A short HTML fragment with the
expected canonical, heading or link is often enough to reproduce a parser
problem. Use placeholder URLs under `example.org` or `.example`.

## Local checks

With Node.js 26, run the following from the repository root.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

Use `npm run dev` for the Vite interface on port 5173 and the API on port
4400. To check the Swift wrapper on macOS, run `npm run app:build`.

## Propose a change

For a bug fix, include a small regression test. The tests in
[tests/crawler.test.mjs](tests/crawler.test.mjs) show how to simulate a
crawl without sending network requests. Document any change to the API in
[shared/types.ts](shared/types.ts).

Before opening a pull request, check that the diff contains only the intended
files. Keep crawl databases, real client URLs, exports, credentials, personal
paths, chat histories and private logs out of commits and issue reports.
