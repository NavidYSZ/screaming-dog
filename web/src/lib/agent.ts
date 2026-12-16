/**
 * Agent-Zustand: Status, Einstellungen, Chat-Liste, Nachrichten und laufende Antworten.
 * Die Antwort-Streams laufen hier (nicht in Komponenten), damit sie einen Ansichtswechsel
 * überstehen.
 */
import { create } from 'zustand';
import type {
  AgentSettings,
  AgentStatus,
  AgentStreamEvent,
  AgentUiContext,
  ChatDetail,
  ChatMessage,
  ChatSummary,
  SendMessageRequest,
  UrlRecord,
} from '../../../shared/types.ts';
import { agentApi, errorText } from './api.ts';
import { getDerived } from './derive.ts';
import { AREA_BY_ID } from './registry.ts';
import { getRow, goTo, select, setView, toast, useStore, type AreaId, type ViewId } from './store.ts';

interface StreamInfo {
  /** Modell denkt nach (Ereignis `thinking`). */
  thinking: boolean;
  /** Seit einem Moment kam kein Text mehr. */
  idle: boolean;
}

interface AgentState {
  status: AgentStatus | null;
  /** Status ließ sich nicht laden (Server nicht erreichbar o. ä.). */
  statusError: string | null;
  chats: ChatSummary[];
  chatsLoaded: boolean;
  /** Geöffneter Chat; null = neuer, noch nicht angelegter Chat. */
  activeId: string | null;
  /** Nachrichten je Chat. */
  messages: Record<string, ChatMessage[]>;
  /** Fehler beim Laden eines Chats. */
  loadError: Record<string, string>;
  /** Eigene, laufende Streams je Chat. */
  streams: Record<string, StreamInfo>;
  /** Neuer Chat wird gerade angelegt. */
  creating: boolean;
  draft: string;
  /** Erhöht sich, wenn die Eingabe den Fokus bekommen soll. */
  focusTick: number;
}

export const useAgent = create<AgentState>(() => ({
  status: null,
  statusError: null,
  chats: [],
  chatsLoaded: false,
  activeId: null,
  messages: {},
  loadError: {},
  streams: {},
  creating: false,
  draft: '',
  focusTick: 0,
}));

const set = useAgent.setState;
const get = useAgent.getState;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Läuft in diesem Chat gerade eine Antwort (eigener Stream oder laut Server)? */
export function isChatRunning(s: AgentState, id: string | null): boolean {
  if (!id) return false;
  return !!s.streams[id] || !!s.chats.find((c) => c.id === id)?.running;
}

export function anyChatRunning(s: AgentState): boolean {
  return Object.keys(s.streams).length > 0 || s.chats.some((c) => c.running);
}

// ─────────────────────────────── Kontext der App ───────────────────────────────

/** Zuletzt besuchte Ansicht außer dem Agenten (auch 'crawls', die Liste gespeicherter Crawls). */
let lastView: ViewId = useStore.getState().view === 'agent' ? 'overview' : useStore.getState().view;
useStore.subscribe((s) => {
  if (s.view !== 'agent') lastView = s.view;
});

function uiContext(): AgentUiContext {
  const s = useStore.getState();
  const isArea = lastView in AREA_BY_ID;
  const filter = isArea ? (s.filters[lastView as AreaId] ?? 'all') : null;
  return {
    view: lastView,
    filter: filter && filter !== 'all' ? filter : null,
    selectedUrlId: isArea ? s.selectedId : null,
  };
}

// ─────────────────────────────── Status & Einstellungen ───────────────────────────────

export async function loadStatus() {
  try {
    const status = await agentApi.status();
    set({ status, statusError: null });
  } catch (e) {
    set({ statusError: errText(e) });
  }
}

export async function saveSettings(patch: Partial<AgentSettings>) {
  const st = get().status;
  if (!st) return;
  const before = st.settings;
  const next = { ...before, ...patch };
  set({ status: { ...st, settings: next } });
  try {
    const saved = await agentApi.saveSettings(next);
    const cur = get().status;
    if (cur) set({ status: { ...cur, settings: saved } });
  } catch (e) {
    toast(`Einstellungen nicht gespeichert: ${errText(e)}`);
    const cur = get().status;
    if (cur) set({ status: { ...cur, settings: before } });
  }
}

// ─────────────────────────────────── Chat-Liste ───────────────────────────────────

let listTimer: ReturnType<typeof setTimeout> | null = null;

export async function refreshChats() {
  try {
    const chats = await agentApi.chats();
    set({ chats, chatsLoaded: true });
  } catch {
    set({ chatsLoaded: true });
  }
  // Antwortet ein Chat ohne eigenen Stream (z. B. nach Neuladen), Liste weiter beobachten.
  if (listTimer) clearTimeout(listTimer);
  listTimer = null;
  const s = get();
  if (s.chats.some((c) => c.running && !s.streams[c.id])) listTimer = setTimeout(() => void refreshChats(), 2000);
}

let started = false;
/** Einmal beim Start der App: Status und Chats laden. */
export function initAgent() {
  if (started) return;
  started = true;
  void loadStatus();
  void refreshChats();
}

function patchChat(id: string, patch: Partial<ChatSummary>) {
  set({ chats: get().chats.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
}

function setMessages(id: string, fn: (list: ChatMessage[]) => ChatMessage[]) {
  const s = get();
  set({ messages: { ...s.messages, [id]: fn(s.messages[id] ?? []) } });
}

export function setDraft(draft: string) {
  set({ draft });
}

export function newChat() {
  stopPolling();
  set({ activeId: null, focusTick: get().focusTick + 1 });
}

export function openChat(id: string) {
  set({ activeId: id, focusTick: get().focusTick + 1 });
  stopPolling();
  if (get().streams[id]) return; // eigener Stream hält die Nachrichten aktuell
  void loadChat(id);
}

async function loadChat(id: string) {
  try {
    const d = await agentApi.chat(id);
    applyDetail(d);
    if (d.chat.running && get().activeId === id) schedulePoll(id);
  } catch (e) {
    if (!get().messages[id]) set({ loadError: { ...get().loadError, [id]: errText(e) } });
  }
}

function applyDetail(d: ChatDetail) {
  const s = get();
  if (s.streams[d.chat.id]) return;
  const { [d.chat.id]: _drop, ...loadError } = s.loadError;
  const known = s.chats.some((c) => c.id === d.chat.id);
  set({
    messages: { ...s.messages, [d.chat.id]: d.messages },
    loadError,
    chats: known ? s.chats.map((c) => (c.id === d.chat.id ? d.chat : c)) : [d.chat, ...s.chats],
  });
}

// Polling für einen geöffneten Chat, der ohne eigenen Stream antwortet.
let pollTimer: ReturnType<typeof setTimeout> | null = null;

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll(id: string, delay = 1000) {
  stopPolling();
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    if (get().activeId !== id || get().streams[id]) return;
    try {
      const d = await agentApi.chat(id);
      if (get().activeId !== id) return;
      applyDetail(d);
      if (d.chat.running) schedulePoll(id);
      else void refreshChats();
    } catch {
      if (get().activeId === id) schedulePoll(id, 3000);
    }
  }, delay);
}

export async function renameChat(id: string, title: string) {
  const t = title.trim();
  const cur = get().chats.find((c) => c.id === id);
  if (!t || !cur || t === cur.title) return;
  patchChat(id, { title: t });
  try {
    const saved = await agentApi.rename(id, t);
    patchChat(id, saved);
  } catch (e) {
    patchChat(id, { title: cur.title });
    toast(`Umbenennen fehlgeschlagen: ${errText(e)}`);
  }
}

const deleted = new Set<string>();

export async function deleteChat(id: string) {
  try {
    await agentApi.remove(id);
  } catch (e) {
    toast(`Löschen fehlgeschlagen: ${errText(e)}`);
    return;
  }
  deleted.add(id);
  controllers.get(id)?.abort();
  const s = get();
  const { [id]: _m, ...messages } = s.messages;
  const { [id]: _s, ...streams } = s.streams;
  set({
    chats: s.chats.filter((c) => c.id !== id),
    messages,
    streams,
    activeId: s.activeId === id ? null : s.activeId,
  });
}

// ─────────────────────────────────── Senden & Stream ───────────────────────────────────

const controllers = new Map<string, AbortController>();
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
let localSeq = 0;

function setStream(id: string, info: StreamInfo | null) {
  const s = get();
  if (info) {
    set({ streams: { ...s.streams, [id]: info } });
  } else if (s.streams[id]) {
    const { [id]: _drop, ...streams } = s.streams;
    set({ streams });
  }
}

function patchStream(id: string, patch: Partial<StreamInfo>) {
  const cur = get().streams[id];
  if (!cur) return;
  const changed = (Object.keys(patch) as (keyof StreamInfo)[]).some((k) => cur[k] !== patch[k]);
  if (changed) setStream(id, { ...cur, ...patch });
}

/** Schickt eine Frage. Ohne geöffneten Chat wird vorher einer angelegt. */
export async function sendMessage(text: string) {
  const t = text.trim();
  const s = get();
  if (!t || s.creating || isChatRunning(s, s.activeId)) return;
  let id = s.activeId;
  if (!id) {
    set({ creating: true });
    try {
      const chat = await agentApi.create();
      id = chat.id;
      set({
        chats: [chat, ...get().chats.filter((c) => c.id !== chat.id)],
        activeId: chat.id,
        messages: { ...get().messages, [chat.id]: [] },
      });
    } catch (e) {
      toast(`Chat konnte nicht angelegt werden: ${errText(e)}`);
      return;
    } finally {
      set({ creating: false });
    }
  }
  set({ draft: '' });
  void runStream(id, t);
}

/** Schickt die letzte Nutzerfrage eines Chats noch einmal. */
export function retryLast(chatId: string) {
  const s = get();
  if (isChatRunning(s, chatId)) return;
  const list = s.messages[chatId] ?? [];
  let idx = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].role === 'user') {
      idx = i;
      break;
    }
  }
  if (idx < 0) return;
  const text = list[idx].parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
  // Nur lokal entstandene Fehlversuche (der Server kennt sie nicht) aus der Liste nehmen.
  setMessages(chatId, (l) => l.filter((m, i) => !(i >= idx && m.id.startsWith('local-'))));
  void runStream(chatId, text);
}

export async function stopAnswer(chatId: string) {
  const ctrl = controllers.get(chatId);
  try {
    await agentApi.abort(chatId);
  } catch (e) {
    if (ctrl) ctrl.abort();
    else toast(`Abbrechen fehlgeschlagen: ${errText(e)}`);
    return;
  }
  if (ctrl) {
    // Endet der Stream nicht von selbst, lokal abbrechen.
    setTimeout(() => {
      if (controllers.get(chatId) === ctrl) ctrl.abort();
    }, 5000);
  } else if (get().activeId === chatId) {
    schedulePoll(chatId, 300);
  }
}

async function runStream(chatId: string, text: string) {
  const n = ++localSeq;
  const now = Date.now();
  const userLocal: ChatMessage = {
    id: `local-u-${n}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: now,
    model: null,
    error: null,
    aborted: false,
  };
  let asstId = `local-a-${n}`;
  const asstLocal: ChatMessage = { ...userLocal, id: asstId, role: 'assistant', parts: [] };
  setMessages(chatId, (l) => [...l, userLocal, asstLocal]);

  const ctrl = new AbortController();
  controllers.set(chatId, ctrl);
  setStream(chatId, { thinking: false, idle: false });
  patchChat(chatId, { running: true });

  const patchAsst = (fn: (m: ChatMessage) => ChatMessage) => {
    if (deleted.has(chatId)) return;
    setMessages(chatId, (l) => l.map((m) => (m.id === asstId ? fn(m) : m)));
  };
  const touchIdle = () => {
    clearTimeout(idleTimers.get(chatId));
    patchStream(chatId, { idle: false, thinking: false });
    idleTimers.set(chatId, setTimeout(() => patchStream(chatId, { idle: true }), 1200));
  };

  let gotStart = false;
  let gotDone = false;

  const apply = (ev: AgentStreamEvent) => {
    switch (ev.type) {
      case 'start': {
        gotStart = true;
        const prevId = asstId;
        asstId = ev.assistantMessage.id;
        if (deleted.has(chatId)) return;
        setMessages(chatId, (l) =>
          l.map((m) => {
            if (m.id === userLocal.id) return ev.userMessage;
            if (m.id === prevId) {
              const parts = ev.assistantMessage.parts.length ? ev.assistantMessage.parts : m.parts;
              return { ...ev.assistantMessage, parts };
            }
            return m;
          }),
        );
        break;
      }
      case 'text':
        touchIdle();
        patchAsst((m) => {
          const last = m.parts[m.parts.length - 1];
          if (last?.type === 'text') {
            return { ...m, parts: [...m.parts.slice(0, -1), { ...last, text: last.text + ev.delta }] };
          }
          return { ...m, parts: [...m.parts, { type: 'text', text: ev.delta }] };
        });
        break;
      case 'thinking':
        clearTimeout(idleTimers.get(chatId));
        patchStream(chatId, { thinking: ev.active, idle: false });
        break;
      case 'tool_start':
        clearTimeout(idleTimers.get(chatId));
        patchStream(chatId, { thinking: false, idle: false });
        patchAsst((m) => ({ ...m, parts: [...m.parts, ev.part] }));
        break;
      case 'tool_end':
        patchAsst((m) => ({
          ...m,
          parts: m.parts.map((p) =>
            p.type === 'tool' && p.id === ev.id ? { ...p, status: ev.status, summary: ev.summary, output: ev.output } : p,
          ),
        }));
        break;
      case 'title':
        patchChat(chatId, { title: ev.title });
        break;
      case 'error':
        patchAsst((m) => ({ ...m, error: ev.message }));
        break;
      case 'done':
        gotDone = true;
        patchAsst((m) => ({ ...m, aborted: ev.aborted }));
        break;
    }
  };

  try {
    let res: Response;
    try {
      res = await fetch(agentApi.messagesPath(chatId), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, context: uiContext() } satisfies SendMessageRequest),
        signal: ctrl.signal,
      });
    } catch (e) {
      if (ctrl.signal.aborted) throw e;
      throw new Error('Server nicht erreichbar');
    }
    if (!res.ok) throw new Error(await errorText(res));
    if (!res.body) throw new Error('Leere Antwort vom Server');

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const feed = (line: string) => {
      const l = line.trim();
      if (!l) return;
      let ev: AgentStreamEvent;
      try {
        ev = JSON.parse(l) as AgentStreamEvent;
      } catch {
        return;
      }
      apply(ev);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        feed(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (gotDone) break;
    }
    buf += dec.decode();
    feed(buf);
    if (!gotDone) {
      if (!gotStart) throw new Error('Die Antwort brach unerwartet ab.');
      // Verbindung weg, bevor `done` kam: Stand beim Server nachsehen.
      patchAsst((m) => (m.error ? m : { ...m, error: 'Die Verbindung zur Antwort ist abgebrochen.' }));
    }
  } catch (e) {
    if (ctrl.signal.aborted) patchAsst((m) => ({ ...m, aborted: true }));
    else patchAsst((m) => ({ ...m, error: errText(e) }));
  } finally {
    clearTimeout(idleTimers.get(chatId));
    idleTimers.delete(chatId);
    if (controllers.get(chatId) === ctrl) controllers.delete(chatId);
    setStream(chatId, null);
    if (!deleted.has(chatId)) {
      patchChat(chatId, { running: false });
      if (gotStart && !gotDone && !ctrl.signal.aborted) {
        if (get().activeId === chatId) void loadChat(chatId);
      }
      void refreshChats();
    }
  }
}

// ─────────────────────────────────── App-Sprungmarken ───────────────────────────────────

/** Führt einen `sd:`-Link aus (siehe shared/types.ts). */
export function openAppLink(href: string) {
  const [kind, a, b] = href.replace(/^sd:\/*/i, '').split('/');
  if (kind === 'view' && a) {
    if ((a === 'overview' || a === 'issues' || a === 'crawls') && !b) return setView(a);
    const area = AREA_BY_ID[a as AreaId];
    if (!area) return toast(`Unbekannter Bereich „${a}“.`);
    const filter = b ? decodeURIComponent(b) : 'all';
    if (filter !== 'all' && !area.filters.some((f) => f.id === filter)) {
      return toast(`Unbekannter Filter „${filter}“ in ${area.label}.`);
    }
    return goTo(area.id, filter);
  }
  if (kind === 'url' && a) {
    // URL-IDs gelten nur innerhalb eines Crawls: bezieht sich der Chat auf einen anderen
    // als den geöffneten, würde die ID auf eine fremde URL zeigen.
    const chat = get().chats.find((c) => c.id === get().activeId);
    if (chat?.crawlId && chat.crawlId !== useStore.getState().crawlId) {
      return toast(
        `Dieser Chat bezieht sich auf einen anderen Crawl${chat.crawlHost ? ` (${chat.crawlHost})` : ''}. Öffne ihn, um die URL anzusehen.`,
      );
    }
    const id = Number(a);
    const row = Number.isInteger(id) ? getRow(id) : undefined;
    if (!row) return toast('Diese URL gibt es im geöffneten Crawl nicht.');
    goTo(row.scope === 'external' ? 'external' : 'internal', 'all');
    return select(id);
  }
  toast('Unbekannter App-Link.');
}

/**
 * Sucht eine Adresse im geöffneten Crawl. Antworten verlinken gecrawlte URLs mit ihrer
 * echten Adresse; die App schlägt selbst nach, statt sich auf IDs vom Modell zu verlassen.
 */
export function findCrawledUrl(href: string): UrlRecord | undefined {
  const byUrl = getDerived(useStore.getState().viewRev).ctx.byUrl;
  // Modelle lassen den Schrägstrich am Ende gern weg oder hängen einen an.
  return byUrl.get(href) ?? byUrl.get(href.endsWith('/') ? href.slice(0, -1) : `${href}/`);
}

/** Öffnet eine gecrawlte URL in der Tabelle samt Detailpanel. */
export function openCrawledUrl(href: string) {
  const row = findCrawledUrl(href);
  if (!row) return toast('Diese URL gibt es im geöffneten Crawl nicht.');
  goTo(row.scope === 'external' ? 'external' : 'internal', 'all');
  select(row.id);
}
