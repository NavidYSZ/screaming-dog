/**
 * Darstellung von Agent-Antworten (Markdown + GFM).
 * Antworten können Text fremder Websites enthalten: kein rohes HTML, keine Bilder laden,
 * nur http(s)-, mailto- und sd:-Links.
 */
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Element, ElementContent } from 'hast';
import clsx from 'clsx';
import { ArrowUpRight, Check, Copy, Link2 } from 'lucide-react';
import { findCrawledUrl, openAppLink, openCrawledUrl } from '../lib/agent.ts';
import { hostOf } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { copyText } from '../lib/native.ts';

function textOf(node: Element | ElementContent | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(textOf).join('');
  return '';
}

const SAFE_URL = /^(sd:|https?:\/\/|mailto:)/i;
const urlTransform = (url: string) => (SAFE_URL.test(url.trim()) ? url.trim() : '');

// ─────────────────────────────────── Code ───────────────────────────────────

export function CopyButton({ text, label = 'Kopieren', className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? 'Kopiert' : label}
      title={copied ? 'Kopiert' : label}
      onClick={() => {
        void copyText(text)?.then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      className={clsx(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-3 transition-colors duration-150 hover:bg-surface-3 hover:text-fg',
        className,
      )}
    >
      {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
    </button>
  );
}

/**
 * `pinnedCopy`: Kopier-Knopf immer sichtbar statt nur bei Hover. Der Text bricht dann um und
 * lässt rechts Platz für den Knopf (für kurze Befehle in schmalen Bereichen).
 */
export function CodeBlock({ code, className, pinnedCopy }: { code: string; className?: string; pinnedCopy?: boolean }) {
  return (
    <div className={clsx('group/code relative', className)}>
      <pre
        className={clsx(
          'rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs leading-5 text-fg',
          pinnedCopy ? 'pr-10 whitespace-pre-wrap wrap-anywhere' : 'overflow-x-auto',
        )}
      >
        <code>{code}</code>
      </pre>
      <CopyButton
        text={code}
        label="Code kopieren"
        className={clsx(
          'absolute top-1.5 right-1.5 border border-line bg-surface',
          !pinnedCopy && 'opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100',
        )}
      />
    </div>
  );
}

// ─────────────────────────────────── Links ───────────────────────────────────

function JumpChip({ href, children }: { href: string; children: ReactNode }) {
  // Zwei Arten: sd:-Sprungmarken und echte Adressen, die im geöffneten Crawl vorkommen.
  const crawled = /^https?:/i.test(href);
  const isUrl = crawled || /^sd:\/*url\//i.test(href);
  return (
    <button
      type="button"
      onClick={() => (crawled ? openCrawledUrl(href) : openAppLink(href))}
      title={isUrl ? `In der App öffnen: ${crawled ? href : 'URL'}` : 'Ansicht in der App öffnen'}
      className="relative -top-px mx-px inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-accent-soft px-1.5 align-middle text-xs leading-5 font-medium text-accent-fg hover:underline"
    >
      {isUrl && <Link2 size={12} strokeWidth={2} className="shrink-0" />}
      <span className="min-w-0 truncate">{children}</span>
      <ArrowUpRight size={12} strokeWidth={2} className="shrink-0" />
    </button>
  );
}

/**
 * http(s)-Link aus einer Antwort: zeigt er auf eine URL des geöffneten Crawls, wird er zur
 * Sprungmarke in die App, sonst ein normaler externer Link. Hängt an `viewRev`, damit sich
 * die Darstellung anpasst, wenn Zeilen nachgeladen werden oder ein anderer Crawl geöffnet wird.
 */
function WebLink({ href, text, children }: { href: string; text: string; children: ReactNode }) {
  useStore((s) => s.viewRev);
  if (findCrawledUrl(href)) return <JumpChip href={href}>{children}</JumpChip>;
  return (
    <ExternalLink href={href} text={text}>
      {children}
    </ExternalLink>
  );
}

const LOOKS_LIKE_URL =/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?$/i;

function ExternalLink({ href, text, children }: { href: string; text: string; children: ReactNode }) {
  // Sieht der Linktext wie eine Adresse aus, die woanders hinführt, das echte Ziel dazuschreiben.
  const t = text.trim();
  let hint = '';
  if (/^https?:/i.test(href) && LOOKS_LIKE_URL.test(t)) {
    const shown = hostOf(/^https?:\/\//i.test(t) ? t : `https://${t}`).toLowerCase();
    const real = hostOf(href).toLowerCase();
    if (shown.replace(/^www\./, '') !== real.replace(/^www\./, '')) hint = real;
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
      className="text-accent-fg underline decoration-accent-fg/35 underline-offset-2 hover:decoration-accent-fg"
    >
      {children}
      {hint && <span className="text-fg-3 no-underline"> ({hint})</span>}
    </a>
  );
}

// ─────────────────────────────────── Tabellen ───────────────────────────────────

const NumCols = createContext<Set<number>>(new Set());
const NUMBER = /^[-−+]?\d[\d.,'   ]*(\s?(%|ms|s|B|KB|kB|MB))?$/;
const BLANK = /^(|–|-|—)$/;

function cellsOf(row: Element): Element[] {
  return row.children.filter((c): c is Element => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'));
}

/** Spalten, in denen alle (nicht leeren) Zellen Zahlen sind. */
function numericCols(table: Element | undefined): Set<number> {
  const cols = new Set<number>();
  const body = table?.children.find((c): c is Element => c.type === 'element' && c.tagName === 'tbody');
  if (!body) return cols;
  const rows = body.children.filter((c): c is Element => c.type === 'element' && c.tagName === 'tr').map(cellsOf);
  const width = Math.max(0, ...rows.map((r) => r.length));
  for (let i = 0; i < width; i++) {
    let any = false;
    let ok = true;
    for (const r of rows) {
      const t = textOf(r[i]).trim();
      if (BLANK.test(t)) continue;
      if (!NUMBER.test(t)) {
        ok = false;
        break;
      }
      any = true;
    }
    if (ok && any) cols.add(i);
  }
  return cols;
}

function isNum(props: object): boolean {
  return (props as Record<string, unknown>)['data-num'] === '1';
}

// ─────────────────────────────────── Elemente ───────────────────────────────────

const components: Components = {
  h1: ({ node: _n, ...p }) => <h1 {...p} className="text-lg font-semibold text-fg" />,
  h2: ({ node: _n, ...p }) => <h2 {...p} className="text-base font-semibold text-fg" />,
  h3: ({ node: _n, ...p }) => <h3 {...p} className="text-base font-semibold text-fg" />,
  h4: ({ node: _n, ...p }) => <h4 {...p} className="text-base font-semibold text-fg" />,
  h5: ({ node: _n, ...p }) => <h5 {...p} className="text-base font-semibold text-fg" />,
  h6: ({ node: _n, ...p }) => <h6 {...p} className="text-base font-semibold text-fg" />,
  strong: ({ node: _n, ...p }) => <strong {...p} className="font-semibold" />,
  ul: ({ node: _n, ...p }) => <ul {...p} className="list-disc space-y-1 pl-5 marker:text-fg-3 [li>&]:mt-1" />,
  ol: ({ node: _n, ...p }) => <ol {...p} className="list-decimal space-y-1 pl-5 marker:text-fg-3 [li>&]:mt-1" />,
  li: ({ node: _n, ...p }) => <li {...p} className="pl-0.5 [&>p+p]:mt-2" />,
  blockquote: ({ node: _n, ...p }) => (
    <blockquote {...p} className="border-l-2 border-line-strong pl-3 text-fg-2 [&>*+*]:mt-2" />
  ),
  hr: () => <hr className="border-line" />,
  code: ({ node: _n, className: _c, ...p }) => (
    <code {...p} className="rounded-sm bg-surface-3 px-1 py-px font-mono text-xs" />
  ),
  pre: ({ node }) => <CodeBlock code={textOf(node).replace(/\n$/, '')} />,
  a: ({ node, href, children }) => {
    const h = href ?? '';
    if (/^sd:/i.test(h)) return <JumpChip href={h}>{children}</JumpChip>;
    if (/^https?:/i.test(h))
      return (
        <WebLink href={h} text={textOf(node)}>
          {children}
        </WebLink>
      );
    if (/^mailto:/i.test(h))
      return (
        <ExternalLink href={h} text={textOf(node)}>
          {children}
        </ExternalLink>
      );
    return <span>{children}</span>;
  },
  img: ({ src, alt }) => {
    const label = `Bild: ${alt?.trim() || 'ohne Alt-Text'}`;
    if (typeof src === 'string' && /^https?:/i.test(src))
      return (
        <a
          href={src}
          target="_blank"
          rel="noreferrer"
          title={src}
          className="text-accent-fg underline decoration-accent-fg/35 underline-offset-2 hover:decoration-accent-fg"
        >
          {label}
        </a>
      );
    return <span className="text-fg-2">{label}</span>;
  },
  table: ({ node, children }) => (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-xs">
        <NumCols.Provider value={numericCols(node)}>{children}</NumCols.Provider>
      </table>
    </div>
  ),
  thead: ({ node: _n, ...p }) => <thead {...p} className="border-b border-line bg-surface-2" />,
  tr: function Tr({ node: _n, children, ...p }) {
    const cols = useContext(NumCols);
    let i = 0;
    return (
      <tr {...p} className="border-b border-line last:border-b-0">
        {Children.map(children, (c) => {
          if (!isValidElement(c)) return c;
          return cloneElement(c as ReactElement<Record<string, unknown>>, { 'data-num': cols.has(i++) ? '1' : undefined });
        })}
      </tr>
    );
  },
  th: ({ node: _n, ...p }) => (
    <th
      {...p}
      className={clsx(
        'h-8 px-3 text-left align-middle text-2xs font-medium whitespace-nowrap text-fg-2',
        isNum(p) && 'text-right',
      )}
    />
  ),
  td: ({ node: _n, ...p }) => (
    <td {...p} className={clsx('px-3 py-1.5 align-top text-xs text-fg', isNum(p) && 'text-right whitespace-nowrap tnum')} />
  ),
};

const REMARK = [remarkGfm];

export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return (
    <div className="text-base leading-[1.65] break-words text-fg [&>*+*]:mt-3 [&>*+:is(h1,h2,h3,h4,h5,h6)]:mt-5">
      <ReactMarkdown remarkPlugins={REMARK} components={components} urlTransform={urlTransform} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
});
