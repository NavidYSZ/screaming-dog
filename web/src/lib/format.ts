const nf = new Intl.NumberFormat('de-DE');
const nf1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const fmtNum = (n: number) => nf.format(n);
export const fmtDec = (n: number) => nf1.format(n);

export function fmtBytes(n: number): string {
  if (!n) return '–';
  if (n < 1024) return `${fmtNum(n)} B`;
  if (n < 1024 * 1024) return `${fmtDec(n / 1024)} KB`;
  return `${fmtDec(n / 1024 / 1024)} MB`;
}

export function fmtPct(part: number, total: number): string {
  if (!total) return '0 %';
  const p = (part / total) * 100;
  if (p > 0 && p < 1) return '< 1 %';
  return `${fmtNum(Math.round(p))} %`;
}

/** mm:ss bzw. h:mm:ss */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (x: number) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

const dtf = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export const fmtDateTime = (ts: number) => dtf.format(new Date(ts));

export function fmtRelative(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Std.`;
  const d = Math.round(h / 24);
  if (d === 1) return 'gestern';
  if (d < 30) return `vor ${d} Tagen`;
  return new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(
    new Date(ts),
  );
}

export const plural = (n: number, one: string, many: string) => `${fmtNum(n)} ${n === 1 ? one : many}`;

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Teilt eine absolute URL in Origin-Teil (ohne https://) und Pfad+Query. */
export function splitUrl(url: string): [string, string] {
  const p = url.indexOf('//');
  if (p < 0) return ['', url];
  const s = url.indexOf('/', p + 2);
  const origin = s < 0 ? url : url.slice(0, s);
  const rest = s < 0 ? '/' : url.slice(s);
  return [origin.startsWith('https://') ? origin.slice(8) : origin, rest];
}

/** Pfad (ohne Query) einer URL, '' bei ungültiger URL. */
export function pathOf(url: string): string {
  const [, rest] = splitUrl(url);
  const q = rest.search(/[?#]/);
  return q < 0 ? rest : rest.slice(0, q);
}

/** Ergänzt https:// und prüft grob auf eine gültige http(s)-URL. */
export function normalizeInputUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return u.href;
  } catch {
    return null;
  }
}
