import type { Kind } from '../shared/types.ts';

const MAX_URL_LENGTH = 2000;

/**
 * Resolves `raw` against `base` and normalizes it: http/https only, no fragment,
 * lowercase host, no default port, empty path → '/', query untouched.
 * Returns null for everything that is not a crawlable URL.
 */
export function normalizeUrl(raw: string, base?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  let u: URL;
  try {
    u = new URL(trimmed, base);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null; // fetch refuses URLs with credentials
  u.hash = '';
  const href = u.href;
  return href.length > MAX_URL_LENGTH ? null : href;
}

/** Like normalizeUrl, but adds https:// to input without a scheme (user input). */
export function normalizeUserUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // "mailto:…" has a scheme, "example.com:8080/…" is host:port
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed);
  return normalizeUrl(hasScheme ? trimmed : `https://${trimmed}`);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const stripWww = (host: string) => (host.startsWith('www.') ? host.slice(4) : host);

/** Builds the "is this URL internal?" check. www. is ignored on both sides. */
export function makeInternalCheck(hosts: string[], subdomains: boolean): (url: string) => boolean {
  const bases = new Set(hosts.map(stripWww));
  return (url) => {
    const host = stripWww(hostOf(url));
    if (bases.has(host)) return true;
    if (!subdomains) return false;
    for (const base of bases) if (host.endsWith(`.${base}`)) return true;
    return false;
  };
}

export function kindFromContentType(contentType: string): Kind | null {
  const ct = contentType.toLowerCase();
  if (!ct) return null;
  if (ct.includes('html')) return 'html';
  if (ct.startsWith('image/')) return 'image';
  if (ct.includes('text/css')) return 'css';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'js';
  if (ct.includes('application/pdf')) return 'pdf';
  return null;
}

const EXTENSION_KINDS: Record<string, Kind> = {
  html: 'html', htm: 'html', php: 'html', asp: 'html', aspx: 'html', jsp: 'html',
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', avif: 'image',
  svg: 'image', ico: 'image', bmp: 'image', tif: 'image', tiff: 'image',
  css: 'css',
  js: 'js', mjs: 'js',
  pdf: 'pdf',
};

export function kindFromExtension(url: string): Kind | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = /\.([a-z0-9]{1,5})$/i.exec(path);
  return m ? (EXTENSION_KINDS[m[1].toLowerCase()] ?? null) : null;
}

/**
 * Final kind of a fetched URL. The Content-Type only describes the resource itself on
 * 2xx responses (a 404 page for a missing image is HTML), otherwise the extension or
 * the hint from how the URL was referenced (img/css/js link) decides.
 */
export function resolveKind(contentType: string, status: number, url: string, hint: Kind): Kind {
  if (status >= 200 && status < 300 && contentType) {
    return kindFromContentType(contentType) ?? kindFromExtension(url) ?? 'other';
  }
  return kindFromExtension(url) ?? hint;
}
