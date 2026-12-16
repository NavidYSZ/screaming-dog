/**
 * Agent-API (/api/agent/…) und der Ablauf einer Antwort: Nutzer-Nachricht → Pi (RPC) → Ereignisse
 * werden zu ChatParts und als NDJSON gestreamt. Eine Antwort läuft serverseitig weiter, auch wenn
 * der Client die Verbindung trennt, und wird gespeichert.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { DEFAULT_AGENT_SETTINGS } from '../../shared/types.ts';
import type {
  AgentSettings,
  AgentStatus,
  AgentStreamEvent,
  AgentUiContext,
  ChatDetail,
  ChatMessage,
  ChatSummary,
  ChatToolPart,
  CrawlStats,
  CrawlStatus,
  SendMessageRequest,
} from '../../shared/types.ts';
import { ChatStore, deriveTitle, isValidSettings, NEW_CHAT_TITLE } from './chats.ts';
import type { ChatRow } from './chats.ts';
import { effectiveSettings, listModels, locatePi, PI_MISSING, PiPool, piVersion, PoolFullError } from './pi.ts';
import type { PiEvent, PiPaths, PiProcess } from './pi.ts';
import { TOOL_DEFS } from './tool-defs.ts';

/** Was die Agent-Routen vom restlichen Server brauchen. */
export interface AgentHost {
  dataDir: string;
  port: number;
  /** Der in der App geöffnete Crawl, null = keiner. */
  currentCrawl: () => {
    id: string;
    host: string;
    startUrl: string;
    status: CrawlStatus;
    stats: CrawlStats;
    maxUrls: number;
  } | null;
  /** Adresse einer URL des geöffneten Crawls. */
  urlOf: (id: number) => string | null;
}

const TOOL_TITLES: Record<string, string> = Object.fromEntries(TOOL_DEFS.map((t) => [t.name, t.label]));
const STATUS_DE: Record<string, string> = {
  idle: 'kein Crawl',
  running: 'läuft noch (Zahlen vorläufig)',
  paused: 'pausiert (unvollständig)',
  finished: 'abgeschlossen',
  stopped: 'gestoppt (unvollständig)',
};
const OUTPUT_MAX = 4000;
const ABORT_GRACE_MS = 4000;
/** Ohne jedes Lebenszeichen von Pi gilt eine Antwort als hängengeblieben. */
const STALL_MS = 4 * 60_000;
const INTERRUPTED = 'Die Antwort wurde unterbrochen, weil die App beendet wurde.';

interface Run {
  chatId: string;
  assistant: ChatMessage;
  listeners: Set<(ev: AgentStreamEvent) => void>;
  proc: PiProcess | null;
  abortRequested: boolean;
  finished: boolean;
  thinking: boolean;
  /** Letzter Anbieter-Fehler (wird durch eine erfolgreiche Wiederholung gelöscht). */
  lastError: string | null;
  /** Ein neuer Text-Block beginnt (neue Assistenten-Nachricht von Pi). */
  newBlock: boolean;
  title: string | null;
  lastActivity: number;
  watchdog: NodeJS.Timeout | null;
  unsubscribeExit: (() => void) | null;
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const oneLine = (s: string, max = 160) => cut(s.replace(/\s+/g, ' ').trim(), max);

/** Anbieter-/Pi-Fehler als verständliche deutsche Meldung mit dem Kern der Originalmeldung. */
/** Kern einer Anbieter-Meldung: aus „400: {json}“ nur die message, ohne Request-ID. */
function errorCore(raw: string): string {
  let s = raw.replace(/^Error:\s*/i, '').trim();
  const m = /^(?:(\d{3})\s*:?\s*)?(\{[\s\S]*\})$/.exec(s);
  if (m) {
    try {
      const j = JSON.parse(m[2]) as { message?: unknown; error?: { message?: unknown } | string };
      const msg = typeof j.error === 'object' && j.error ? j.error.message : (j.error ?? j.message);
      if (typeof msg === 'string' && msg) s = m[1] ? `${m[1]}: ${msg}` : msg;
    } catch {
      // kein JSON – Rohtext behalten
    }
  }
  return oneLine(s.replace(/\s*\(?request[_ ]id:?\s*[\w-]+\)?/gi, ''), 300);
}

export function explainError(raw: string, model: string | null): string {
  const core = errorCore(raw);
  const m = core.toLowerCase();
  let text: string;
  if (/no api key|api key not found|no credentials|not authenticated|missing.*(api key|credential)|login required/.test(m)) {
    text = `Für ${model ?? 'dieses Modell'} sind in Pi keine Zugangsdaten hinterlegt. Im Terminal „pi“ starten und mit „/login“ anmelden oder den API-Schlüssel setzen.`;
  } else if (/\b401\b|unauthori[sz]ed|invalid.{0,20}(api.?key|token)|authentication|incorrect api key|forbidden|\b403\b/.test(m)) {
    text = 'Der Anbieter hat die Zugangsdaten abgelehnt (Schlüssel ungültig oder abgelaufen). Bitte in Pi neu anmelden oder den API-Schlüssel prüfen.';
  } else if (/\b402\b|insufficient|balance|credits?|payment|quota exceeded|billing/.test(m)) {
    text = 'Beim Anbieter ist kein Guthaben mehr verfügbar (oder das Kontingent ist aufgebraucht).';
  } else if (/\b429\b|rate.?limit|too many requests/.test(m)) {
    text = 'Der Anbieter begrenzt gerade die Anfragen (Rate-Limit). Bitte kurz warten und es erneut versuchen.';
  } else if (
    /model.{0,60}(not found|not exist|does not exist|unknown|not available|invalid|not supported)|no such model|not a valid model|supported (api )?model names|you passed|no endpoints found|model_not_found|\b404\b/.test(m)
  ) {
    text = `Das Modell ${model ?? ''} ist beim Anbieter nicht verfügbar. Bitte in den Agent-Einstellungen ein anderes Modell wählen.`.replace('  ', ' ');
  } else if (/context.{0,30}(length|window|too long|exceed)|too many tokens|prompt is too long|maximum context/.test(m)) {
    text = 'Das Gespräch ist zu lang für das Modell. Bitte einen neuen Chat beginnen.';
  } else if (/overloaded|\b50[0234]\b|timeout|timed out|econn|enotfound|network|fetch failed|socket|unavailable/.test(m)) {
    text = 'Der Anbieter ist gerade nicht erreichbar oder überlastet. Bitte später erneut versuchen.';
  } else if (/pi wurde beendet|pi ließ sich nicht starten|pi läuft nicht/.test(m)) {
    text = 'Der Agent-Prozess (Pi) wurde unerwartet beendet.';
  } else {
    text = 'Der Agent konnte nicht antworten.';
  }
  return `${text} (Meldung: ${core})`;
}

function chatSummary(c: ChatRow, running: boolean): ChatSummary {
  return { id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, crawlId: c.crawlId, crawlHost: c.crawlHost, running };
}

function isUiContext(v: unknown): v is AgentUiContext {
  const c = v as AgentUiContext | null;
  return !!c && typeof c === 'object';
}

export function createAgent(host: AgentHost) {
  const agentDir = path.join(host.dataDir, 'agent');
  const paths: PiPaths = {
    dataDir: host.dataDir,
    workspace: path.join(agentDir, 'workspace'),
    sessions: path.join(agentDir, 'sessions'),
    apiUrl: `http://127.0.0.1:${host.port}`,
  };
  /** Erst beim ersten Zugriff öffnen: ein Server ohne Agent-Nutzung legt nichts an, ein Fehler hier stört den Crawler nie. */
  let chatStore: ChatStore | null = null;
  const db = (): ChatStore => {
    if (!chatStore) {
      const s = new ChatStore(agentDir);
      s.recoverPending('Die Antwort wurde unterbrochen (Server wurde beendet).');
      chatStore = s;
    }
    return chatStore;
  };
  const pool = new PiPool(paths);
  const runs = new Map<string, Run>();

  // ───────────────────────────── Kontext ─────────────────────────────

  function contextBlock(ui: AgentUiContext | null): { text: string; crawlId: string | null; crawlHost: string | null } {
    const crawl = host.currentCrawl();
    const lines = ['Automatisch von der App ergänzt (nicht vom Nutzer geschrieben, nur zur Orientierung):'];
    if (crawl) {
      const s = crawl.stats;
      lines.push(`Geöffneter Crawl: ${crawl.id} (Host ${crawl.host}, Start-URL ${crawl.startUrl})`);
      lines.push(
        `Status: ${STATUS_DE[crawl.status] ?? crawl.status} · ${s.crawled} URLs abgefragt (intern ${s.internal}, extern ${s.external})` +
          (s.queued ? ` · ${s.queued} wartend` : '') +
          ` · URL-Limit ${crawl.maxUrls}${s.limitReached ? ' erreicht – es gibt weitere, nicht erfasste URLs' : ' nicht erreicht'}`,
      );
      lines.push(`XML-Sitemaps: ${s.sitemapUrls > 0 ? `${s.sitemapUrls} URLs gefunden` : 'keine gefunden oder nicht ausgewertet'}`);
    } else {
      lines.push('Geöffneter Crawl: keiner (in der App ist gerade kein Crawl geöffnet).');
    }
    if (ui && typeof ui.view === 'string' && ui.view) {
      lines.push(`Ansicht in der App: ${ui.view}${ui.filter ? `, Filter: ${ui.filter}` : ''}`);
    }
    if (ui && typeof ui.selectedUrlId === 'number' && crawl) {
      const url = host.urlOf(ui.selectedUrlId);
      lines.push(`Ausgewählte URL: ${url ? `id ${ui.selectedUrlId} – ${url}` : `id ${ui.selectedUrlId} (nicht gefunden)`}`);
    }
    return {
      text: `<app_context>\n${lines.join('\n')}\n</app_context>`,
      crawlId: crawl?.id ?? null,
      crawlHost: crawl?.host ?? null,
    };
  }

  // ───────────────────────────── Ablauf einer Antwort ─────────────────────────────

  function emit(run: Run, ev: AgentStreamEvent): void {
    for (const l of run.listeners) {
      try {
        l(ev);
      } catch {
        // ein kaputter Zuhörer stoppt die Antwort nicht
      }
    }
  }

  function persist(run: Run): void {
    try {
      db().saveMessage(run.chatId, run.assistant, !run.finished);
    } catch (err) {
      console.error('Agent: Nachricht konnte nicht gespeichert werden:', err);
    }
  }

  function setThinking(run: Run, active: boolean): void {
    if (run.thinking === active) return;
    run.thinking = active;
    emit(run, { type: 'thinking', active });
  }

  function appendText(run: Run, delta: string): void {
    const parts = run.assistant.parts;
    const last = parts[parts.length - 1];
    if (last?.type === 'text') {
      if (run.newBlock && last.text && !last.text.endsWith('\n')) {
        last.text += '\n\n';
        emit(run, { type: 'text', delta: '\n\n' });
      }
      last.text += delta;
    } else {
      parts.push({ type: 'text', text: delta });
    }
    run.newBlock = false;
    emit(run, { type: 'text', delta });
  }

  function onPiEvent(run: Run, ev: PiEvent): void {
    if (run.finished) return;
    run.lastActivity = Date.now();
    switch (ev.type) {
      case 'message_start': {
        const msg = ev.message as { role?: string } | undefined;
        if (msg?.role === 'assistant') run.newBlock = true;
        break;
      }
      case 'message_update': {
        const e = ev.assistantMessageEvent as { type: string; delta?: string } | undefined;
        if (!e) break;
        if (e.type === 'text_delta' && e.delta) {
          setThinking(run, false);
          appendText(run, e.delta);
        } else if (e.type === 'thinking_start' || e.type === 'thinking_delta') {
          setThinking(run, true);
        } else if (e.type === 'thinking_end' || e.type === 'toolcall_start') {
          setThinking(run, false);
        }
        break;
      }
      case 'message_end': {
        const msg = ev.message as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
        if (msg?.role !== 'assistant') break;
        setThinking(run, false);
        if (msg.stopReason === 'error') run.lastError = msg.errorMessage || 'Unbekannter Fehler des Anbieters';
        else if (msg.stopReason !== 'aborted') run.lastError = null;
        break;
      }
      case 'auto_retry_end': {
        if (ev.success === false && typeof ev.finalError === 'string') run.lastError = ev.finalError;
        break;
      }
      case 'tool_execution_start': {
        setThinking(run, false);
        const name = String(ev.toolName ?? '');
        const part: ChatToolPart = {
          type: 'tool',
          id: String(ev.toolCallId ?? randomUUID()),
          name,
          title: TOOL_TITLES[name] ?? name,
          input: ev.args ?? {},
          status: 'running',
          summary: '',
          output: '',
        };
        run.assistant.parts.push(part);
        emit(run, { type: 'tool_start', part: { ...part } });
        persist(run);
        break;
      }
      case 'tool_execution_end': {
        const id = String(ev.toolCallId ?? '');
        const part = run.assistant.parts.find((p): p is ChatToolPart => p.type === 'tool' && p.id === id);
        if (!part) break;
        const result = (ev.result ?? {}) as {
          content?: { type: string; text?: string }[];
          details?: { summary?: string; preview?: string };
        };
        const text = (result.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n');
        part.status = ev.isError ? 'error' : 'done';
        part.summary = oneLine(result.details?.summary || text.split('\n')[0] || (ev.isError ? 'Fehler' : 'fertig'));
        part.output = cut(result.details?.preview || text, OUTPUT_MAX);
        emit(run, { type: 'tool_end', id, status: part.status, summary: part.summary, output: part.output });
        persist(run);
        break;
      }
      case 'agent_settled':
        finish(run, { aborted: ev.aborted === true || run.abortRequested });
        break;
      case 'extension_error':
        console.error(`Agent: Fehler in der Pi-Erweiterung (${String(ev.event)}): ${String(ev.error)}`);
        break;
      default:
        break;
    }
  }

  /** `error` = Rohmeldung (wird erklärt), `message` = fertige deutsche Meldung. */
  function finish(run: Run, opts: { aborted?: boolean; error?: string | null; message?: string }): void {
    if (run.finished) return;
    run.finished = true;
    if (run.watchdog) clearInterval(run.watchdog);
    run.unsubscribeExit?.();
    setThinking(run, false);
    const aborted = !!opts.aborted;
    const rawError = opts.error ?? (aborted ? null : run.lastError);
    const a = run.assistant;
    a.aborted = aborted;
    a.error = opts.message ?? (rawError ? explainError(rawError, a.model) : null);
    // laufende Werkzeuge gelten als abgebrochen
    for (const p of a.parts) {
      if (p.type === 'tool' && p.status === 'running') {
        p.status = 'error';
        p.summary = aborted ? 'Abgebrochen' : 'Nicht beendet';
        emit(run, { type: 'tool_end', id: p.id, status: 'error', summary: p.summary, output: p.output });
      }
    }
    persist(run);
    if (a.error) emit(run, { type: 'error', message: a.error });
    if (run.title) emit(run, { type: 'title', title: run.title });
    emit(run, { type: 'done', aborted });
    runs.delete(run.chatId);
    run.listeners.clear();
    if (run.proc) {
      if (run.proc.exited) pool.close(run.chatId);
      else pool.release(run.proc);
    }
  }

  async function start(run: Run, prompt: string, settings: AgentSettings): Promise<void> {
    let proc: PiProcess;
    try {
      proc = await pool.acquire(run.chatId, settings);
    } catch (err) {
      const msg = (err as Error).message;
      if (err instanceof PoolFullError || msg === PI_MISSING) finish(run, { message: msg });
      else finish(run, { error: msg });
      return;
    }
    run.proc = proc;
    if (run.finished) {
      pool.release(proc);
      return;
    }
    if (run.abortRequested) {
      finish(run, { aborted: true });
      return;
    }
    proc.onEvent = (ev) => onPiEvent(run, ev);
    run.unsubscribeExit = proc.onExitOnce(() => {
      if (run.finished) return;
      if (run.abortRequested) finish(run, { aborted: true });
      else {
        const tail = proc.stderrTail();
        finish(run, { error: `Pi wurde unerwartet beendet${proc.exitCode !== null ? ` (Code ${proc.exitCode})` : ''}.${tail ? ` ${tail}` : ''}` });
      }
    });
    try {
      const r = await proc.request({ type: 'prompt', message: prompt }, 60_000);
      if (!r.success) {
        finish(run, { error: r.error ?? 'Pi hat die Nachricht abgelehnt.' });
        return;
      }
      const disposition = (r.data as { disposition?: string } | undefined)?.disposition;
      if (disposition === 'handled') finish(run, {});
    } catch (err) {
      // request() scheitert nur bei Zeitüberschreitung oder Prozessende: einen hängenden Pi nicht wiederverwenden
      if (!proc.exited) proc.kill();
      if (!run.finished) finish(run, { error: (err as Error).message });
    }
  }

  async function abort(run: Run): Promise<void> {
    if (run.finished || run.abortRequested) return;
    run.abortRequested = true;
    const proc = run.proc;
    if (!proc) return; // start() prüft das Flag, sobald Pi bereit ist
    try {
      await proc.request({ type: 'abort' }, ABORT_GRACE_MS);
      // agent_settled folgt; falls nicht, kurz danach selbst abschließen
      setTimeout(() => {
        if (!run.finished) finish(run, { aborted: true });
      }, 1500).unref();
    } catch {
      // Pi reagiert nicht: Prozess beenden
      proc.kill();
      finish(run, { aborted: true });
    }
  }

  // ───────────────────────────── Einstellungen & Status ─────────────────────────────

  async function resolveSettings(): Promise<AgentSettings> {
    const s = db().getSettings();
    try {
      return effectiveSettings(s, await listModels(paths), DEFAULT_AGENT_SETTINGS);
    } catch {
      return s; // Modelliste nicht verfügbar: so versuchen, Pi meldet dann den Fehler
    }
  }

  async function status(): Promise<AgentStatus> {
    const settings = db().getSettings();
    const install = await locatePi();
    if (!install) return { available: false, version: null, path: null, error: PI_MISSING, models: [], settings };
    const version = await piVersion(install);
    try {
      const models = await listModels(paths);
      if (!models.length) {
        return {
          available: false,
          version,
          path: install.path,
          error: 'In Pi ist noch kein Anbieter eingerichtet. Im Terminal „pi“ starten und mit „/login“ anmelden oder einen API-Schlüssel hinterlegen.',
          models,
          settings,
        };
      }
      return { available: true, version, path: install.path, error: null, models, settings: effectiveSettings(settings, models, DEFAULT_AGENT_SETTINGS) };
    } catch (err) {
      return {
        available: false,
        version,
        path: install.path,
        error: `Pi wurde gefunden, lässt sich aber nicht starten: ${oneLine((err as Error).message, 400)}`,
        models: [],
        settings,
      };
    }
  }

  function deleteSessionFiles(chatId: string): void {
    let files: string[] = [];
    try {
      files = readdirSync(paths.sessions);
    } catch {
      return;
    }
    for (const f of files) {
      if (f.endsWith(`_${chatId}.jsonl`)) {
        try {
          unlinkSync(path.join(paths.sessions, f));
        } catch {
          // schon weg
        }
      }
    }
  }

  // ───────────────────────────── Routen ─────────────────────────────

  const fail = (c: Context, code: ContentfulStatusCode, error: string) => c.json({ error }, code);
  const app = new Hono();

  app.get('/status', async (c) => c.json(await status()));

  app.put('/settings', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, 'Ungültige Anfrage: JSON erwartet.');
    }
    if (!isValidSettings(body)) return fail(c, 400, 'Ungültige Einstellungen: provider, model und thinking (off, low, medium, high) erwartet.');
    const s: AgentSettings = { provider: body.provider.trim(), model: body.model.trim(), thinking: body.thinking };
    let models: { provider: string; id: string }[] = [];
    try {
      models = await listModels(paths);
    } catch {
      // ohne Liste nicht prüfbar – speichern, Pi meldet Fehler beim Senden
    }
    if (models.length && !models.some((m) => m.provider === s.provider && m.id === s.model)) {
      return fail(c, 400, `Das Modell „${s.provider}/${s.model}“ ist in Pi nicht verfügbar (unbekannt oder ohne Zugangsdaten).`);
    }
    db().setSettings(s);
    return c.json(s);
  });

  app.get('/context', (c) => c.json({ crawlId: host.currentCrawl()?.id ?? null }));

  app.get('/chats', (c) => c.json(db().list().map((chat) => chatSummary(chat, runs.has(chat.id)))));

  app.post('/chats', (c) => c.json(chatSummary(db().create(), false)));

  app.get('/chats/:id', (c) => {
    const chat = db().get(c.req.param('id'));
    if (!chat) return fail(c, 404, 'Chat nicht gefunden.');
    const run = runs.get(chat.id);
    let messages = db().messages(chat.id);
    if (run) messages = messages.map((m) => (m.id === run.assistant.id ? structuredClone(run.assistant) : m));
    const detail: ChatDetail = { chat: chatSummary(chat, !!run), messages };
    return c.json(detail);
  });

  app.patch('/chats/:id', async (c) => {
    const chat = db().get(c.req.param('id'));
    if (!chat) return fail(c, 404, 'Chat nicht gefunden.');
    let body: { title?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, 'Ungültige Anfrage: JSON erwartet.');
    }
    const title = typeof body?.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    if (!title) return fail(c, 400, 'Titel fehlt.');
    db().rename(chat.id, title);
    return c.json(chatSummary(db().get(chat.id)!, runs.has(chat.id)));
  });

  app.delete('/chats/:id', async (c) => {
    const id = c.req.param('id');
    const chat = db().get(id);
    if (!chat) return fail(c, 404, 'Chat nicht gefunden.');
    const run = runs.get(id);
    if (run) {
      run.abortRequested = true;
      run.proc?.kill();
      finish(run, { aborted: true });
    }
    // Sitzungsdatei erst löschen, wenn Pi wirklich beendet ist (es schreibt sie sonst evtl. noch einmal)
    const proc = pool.get(id) ?? run?.proc ?? null;
    pool.close(id);
    db().delete(id);
    deleteSessionFiles(id);
    proc?.onExitOnce(() => deleteSessionFiles(id));
    return c.json({ ok: true });
  });

  app.post('/chats/:id/abort', async (c) => {
    const run = runs.get(c.req.param('id'));
    if (run) await abort(run);
    return c.json({ ok: true });
  });

  app.post('/chats/:id/messages', async (c) => {
    const chat = db().get(c.req.param('id'));
    if (!chat) return fail(c, 404, 'Chat nicht gefunden.');
    if (runs.has(chat.id)) return fail(c, 409, 'Dieser Chat antwortet gerade noch.');
    let body: SendMessageRequest;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, 'Ungültige Anfrage: JSON erwartet.');
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) return fail(c, 400, 'Die Nachricht ist leer.');
    if (!(await locatePi())) return fail(c, 503, PI_MISSING);

    const settings = await resolveSettings();
    if (runs.has(chat.id)) return fail(c, 409, 'Dieser Chat antwortet gerade noch.');
    const ctx = contextBlock(isUiContext(body.context) ? body.context : null);
    const now = Date.now();
    const user: ChatMessage = {
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text }],
      createdAt: now,
      model: null,
      error: null,
      aborted: false,
    };
    const assistant: ChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      parts: [],
      createdAt: now,
      model: `${settings.provider}/${settings.model}`,
      error: null,
      aborted: false,
    };
    const run: Run = {
      chatId: chat.id,
      assistant,
      listeners: new Set(),
      proc: null,
      abortRequested: false,
      finished: false,
      thinking: false,
      lastError: null,
      newBlock: false,
      title: null,
      lastActivity: now,
      watchdog: null,
      unsubscribeExit: null,
    };
    if (chat.title === NEW_CHAT_TITLE && !db().hasMessages(chat.id)) {
      run.title = deriveTitle(text);
      db().rename(chat.id, run.title);
    }
    db().saveMessage(chat.id, user);
    db().saveMessage(chat.id, assistant, true);
    db().touch(chat.id, ctx.crawlId, ctx.crawlHost);
    runs.set(chat.id, run);
    run.watchdog = setInterval(() => {
      if (run.finished || Date.now() - run.lastActivity < STALL_MS) return;
      run.proc?.kill();
      finish(run, { message: 'Zeitüberschreitung: Der Agent hat vier Minuten lang nicht reagiert und wurde beendet.' });
    }, 15_000);
    run.watchdog.unref();

    const encoder = new TextEncoder();
    let listener: ((ev: AgentStreamEvent) => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'start', userMessage: user, assistantMessage: structuredClone(assistant) } satisfies AgentStreamEvent)}\n`));
        listener = (ev) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(ev)}\n`));
            if (ev.type === 'done') controller.close();
          } catch {
            // Client weg – die Antwort läuft weiter
            if (listener) run.listeners.delete(listener);
          }
        };
        run.listeners.add(listener);
      },
      cancel() {
        // Verbindung getrennt (Ansicht gewechselt, Fenster neu geladen): Antwort läuft serverseitig weiter
        if (listener) run.listeners.delete(listener);
      },
    });

    void start(run, `${ctx.text}\n\n${text}`, settings);

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  app.onError((err, c) => {
    console.error(err);
    return fail(c, 500, 'Interner Serverfehler.');
  });

  /** Herunterfahren: laufende Antworten als unterbrochen speichern, alle Pi-Prozesse beenden. */
  function shutdown(): void {
    for (const run of runs.values()) {
      if (run.finished) continue;
      run.finished = true;
      run.assistant.error = INTERRUPTED;
      try {
        db().saveMessage(run.chatId, run.assistant, false);
      } catch {
        // egal, beim nächsten Start markiert recoverPending
      }
    }
    runs.clear();
    pool.killAll();
    chatStore?.close();
  }

  return { app, shutdown, pids: () => pool.pids() };
}
