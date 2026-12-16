import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Database,
  EyeOff,
  FileSearch,
  Files,
  FolderOpen,
  Globe,
  LayoutDashboard,
  ListChecks,
  LoaderCircle,
  PanelLeft,
  Pencil,
  Plus,
  RotateCw,
  Square,
  Trash2,
  TriangleAlert,
  Unlink,
  Wrench,
} from 'lucide-react';
import type { ChatMessage, ChatSummary, ChatToolPart } from '../../../shared/types.ts';
import {
  deleteChat,
  isChatRunning,
  loadStatus,
  newChat,
  openChat,
  refreshChats,
  renameChat,
  retryLast,
  sendMessage,
  setDraft,
  stopAnswer,
  useAgent,
} from '../lib/agent.ts';
import { fmtNum, hostOf } from '../lib/format.ts';
import { openSettings, useStore } from '../lib/store.ts';
import { CodeBlock, CopyButton, MarkdownText } from './Markdown.tsx';
import { Button, Dot, IC, IconButton, Logo, useClickOutside } from './ui.tsx';

// ─────────────────────────────────── Hilfen ───────────────────────────────────

function useNarrow() {
  const query = '(max-width: 1099px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const h = () => setNarrow(m.matches);
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, []);
  return narrow;
}

const DAY = 86_400_000;

function groupChats(chats: ChatSummary[]) {
  const today = new Date().setHours(0, 0, 0, 0);
  const groups = [
    { label: 'Heute', from: today, items: [] as ChatSummary[] },
    { label: 'Gestern', from: today - DAY, items: [] as ChatSummary[] },
    { label: 'Letzte 7 Tage', from: today - 7 * DAY, items: [] as ChatSummary[] },
    { label: 'Älter', from: -Infinity, items: [] as ChatSummary[] },
  ];
  for (const c of [...chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    groups.find((g) => c.updatedAt >= g.from)?.items.push(c);
  }
  return groups.filter((g) => g.items.length);
}

function messageText(m: ChatMessage): string {
  return m.parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join('\n\n');
}

// ─────────────────────────────────── Chat-Liste ───────────────────────────────────

function RenameInput({ chat, onDone }: { chat: ChatSummary; onDone: () => void }) {
  const [value, setValue] = useState(chat.title);
  const ref = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      value={value}
      maxLength={120}
      aria-label="Chat-Titel"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          ref.current?.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelled.current = true;
          onDone();
        }
      }}
      onBlur={() => {
        if (!cancelled.current) void renameChat(chat.id, value);
        onDone();
      }}
      className="h-8 w-full rounded-md border border-accent bg-surface px-2.5 text-sm text-fg focus-visible:outline-none"
    />
  );
}

function ChatItem({ chat, active, running, onPicked }: { chat: ChatSummary; active: boolean; running: boolean; onPicked: () => void }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (editing) {
    return (
      <li>
        <RenameInput chat={chat} onDone={() => setEditing(false)} />
      </li>
    );
  }

  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => {
          openChat(chat.id);
          onPicked();
        }}
        aria-current={active ? 'page' : undefined}
        title={chat.title}
        className={clsx(
          'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors duration-150 group-focus-within:pr-16 group-hover:pr-16',
          active
            ? 'bg-accent-soft font-medium text-accent-fg'
            : 'text-fg-2 group-hover:bg-surface-3 group-hover:text-fg',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{chat.title}</span>
        {running && <Dot tone="accent" className="animate-pulse group-focus-within:hidden group-hover:hidden" />}
      </button>
      <div
        className={clsx(
          'absolute inset-y-0 right-1 flex items-center gap-0.5 transition-opacity duration-150',
          confirm
            ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
        )}
      >
        {!confirm && (
          <button
            type="button"
            aria-label="Umbenennen"
            title="Umbenennen"
            onClick={() => setEditing(true)}
            className="inline-flex size-6 items-center justify-center rounded-sm text-fg-3 transition-colors duration-150 hover:bg-line hover:text-fg"
          >
            <Pencil size={14} strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          aria-label={confirm ? 'Wirklich löschen?' : 'Chat löschen'}
          title={confirm ? 'Wirklich löschen?' : 'Chat löschen'}
          onClick={() => {
            if (confirm) {
              setConfirm(false);
              void deleteChat(chat.id);
            } else {
              setConfirm(true);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setConfirm(false), 3000);
            }
          }}
          onMouseLeave={() => setConfirm(false)}
          className={clsx(
            'inline-flex h-6 items-center justify-center rounded-sm text-xs font-medium transition-colors duration-150',
            confirm ? 'bg-err-soft px-2 text-err' : 'w-6 text-fg-3 hover:bg-line hover:text-err',
          )}
        >
          {confirm ? 'Wirklich?' : <Trash2 size={14} strokeWidth={1.75} />}
        </button>
      </div>
    </li>
  );
}

function ChatList({ overlay, onPicked }: { overlay: boolean; onPicked: () => void }) {
  const chats = useAgent((s) => s.chats);
  const loaded = useAgent((s) => s.chatsLoaded);
  const activeId = useAgent((s) => s.activeId);
  const streams = useAgent((s) => s.streams);
  const groups = useMemo(() => groupChats(chats), [chats]);

  return (
    <aside
      aria-label="Chats"
      className={clsx(
        'flex w-[264px] shrink-0 flex-col border-r border-line bg-bg',
        overlay && 'animate-sd-fade shadow-pop',
      )}
    >
      <div className="shrink-0 p-2">
        <Button
          icon={Plus}
          className="w-full"
          onClick={() => {
            newChat();
            onPicked();
          }}
        >
          Neuer Chat
        </Button>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loaded && chats.length === 0 && <p className="px-2.5 py-1 text-xs text-fg-3">Noch keine Chats</p>}
        {groups.map((g) => (
          <div key={g.label} className="mt-4 first:mt-2">
            <h3 className="mb-1 px-2.5 text-2xs font-medium tracking-wider text-fg-3 uppercase">{g.label}</h3>
            <ul className="flex flex-col gap-px">
              {g.items.map((c) => (
                <ChatItem
                  key={c.id}
                  chat={c}
                  active={c.id === activeId}
                  running={c.running || !!streams[c.id]}
                  onPicked={onPicked}
                />
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}

// ─────────────────────────────────── Werkzeug-Schritte ───────────────────────────────────

const TOOL_ICON: Record<string, LucideIcon> = {
  query: Database,
  issues: ListChecks,
  crawl_overview: LayoutDashboard,
  url_report: FileSearch,
  list_crawls: FolderOpen,
};

function isEmptyInput(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

function ToolInput({ part }: { part: ChatToolPart }) {
  const input = part.input;
  if (part.name === 'query' && input && typeof input === 'object' && typeof (input as { sql?: unknown }).sql === 'string') {
    const { sql, ...rest } = input as { sql: string } & Record<string, unknown>;
    return (
      <>
        <CodeBlock code={sql.trim()} />
        {!isEmptyInput(rest) && <pre className="font-mono text-2xs break-all whitespace-pre-wrap text-fg-3">{JSON.stringify(rest)}</pre>}
      </>
    );
  }
  if (isEmptyInput(input)) return null;
  return (
    <pre className="rounded-md border border-line bg-surface-2 px-2.5 py-2 font-mono text-2xs break-all whitespace-pre-wrap text-fg-2">
      {JSON.stringify(input)}
    </pre>
  );
}

function ToolStep({ part }: { part: ChatToolPart }) {
  const [open, setOpen] = useState(false);
  const Icon = TOOL_ICON[part.name] ?? Wrench;
  const running = part.status === 'running';
  const error = part.status === 'error';
  const summary = running ? 'läuft …' : part.summary;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="-ml-1.5 flex h-7 max-w-full items-center gap-2 rounded-md px-1.5 text-left text-xs text-fg-2 transition-colors duration-150 hover:bg-surface-2 hover:text-fg"
      >
        {running ? (
          <LoaderCircle size={14} strokeWidth={1.75} className="shrink-0 animate-spin text-fg-3" />
        ) : (
          <Icon size={14} strokeWidth={1.75} className={clsx('shrink-0', error ? 'text-err' : 'text-fg-3')} />
        )}
        <span className="shrink-0">{part.title}</span>
        {summary && (
          <>
            <span className="text-fg-3">·</span>
            <span className={clsx('min-w-0 truncate', error ? 'text-err' : 'text-fg-3')}>{summary}</span>
          </>
        )}
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className={clsx('shrink-0 text-fg-3 transition-transform duration-150', open && 'rotate-90')}
        />
      </button>
      {open && (
        <div className="mt-1 mb-2 flex flex-col gap-2">
          <ToolInput part={part} />
          {part.output && (
            <pre className="max-h-[240px] overflow-auto rounded-md border border-line bg-surface-2 px-2.5 py-2 font-mono text-2xs whitespace-pre text-fg-2">
              {part.output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────── Nachrichten ───────────────────────────────────

function ThinkingDots() {
  return (
    <div className="flex h-6 items-center gap-1" role="status" aria-label="Agent arbeitet">
      {[0, 1, 2].map((i) => (
        <span key={i} className="size-1.5 animate-sd-dot rounded-full bg-fg-3" style={{ animationDelay: `${i * 160}ms` }} />
      ))}
    </div>
  );
}

type Block = { kind: 'text'; key: string; text: string } | { kind: 'tools'; key: string; tools: ChatToolPart[] };

function toBlocks(m: ChatMessage): Block[] {
  const blocks: Block[] = [];
  m.parts.forEach((p, i) => {
    const last = blocks[blocks.length - 1];
    if (p.type === 'text') {
      if (p.text.trim()) blocks.push({ kind: 'text', key: `t${i}`, text: p.text });
    } else if (last?.kind === 'tools') {
      last.tools.push(p);
    } else {
      blocks.push({ kind: 'tools', key: `w${i}`, tools: [p] });
    }
  });
  return blocks;
}

function AssistantMessage({ m, chatId, live, isLast }: { m: ChatMessage; chatId: string; live: boolean; isLast: boolean }) {
  const stream = useAgent((s) => s.streams[chatId]);
  const blocks = toBlocks(m);
  const last = m.parts[m.parts.length - 1];
  const toolRunning = last?.type === 'tool' && last.status === 'running';
  const waiting =
    live && !toolRunning && (!last || last.type === 'tool' || !stream || stream.thinking || stream.idle);
  const text = messageText(m);

  return (
    <div className="group/msg">
      <div className="flex flex-col gap-3">
        {blocks.map((b) =>
          b.kind === 'text' ? (
            <MarkdownText key={b.key} text={b.text} />
          ) : (
            <div key={b.key} className="flex flex-col border-l border-line pl-3">
              {b.tools.map((t) => (
                <ToolStep key={t.id} part={t} />
              ))}
            </div>
          ),
        )}
        {waiting && <ThinkingDots />}
        {m.aborted && <p className="text-sm text-fg-3">Abgebrochen</p>}
        {m.error && (
          <div className="flex items-center gap-3 rounded-lg bg-err-soft px-3 py-2 text-sm text-err">
            <p className="min-w-0 flex-1 break-words">{m.error}</p>
            {isLast && !live && (
              <Button variant="ghost" icon={RotateCw} className="h-7 px-2" onClick={() => retryLast(chatId)}>
                Erneut versuchen
              </Button>
            )}
          </div>
        )}
      </div>
      {!live && (text || m.model) && (
        <div className="mt-1.5 flex h-6 items-center gap-2 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100">
          {text && <CopyButton text={text} label="Antwort kopieren" className="-ml-1" />}
          {m.model && <span className="truncate text-2xs text-fg-3">{m.model}</span>}
        </div>
      )}
    </div>
  );
}

function UserMessage({ m }: { m: ChatMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[80%] rounded-xl bg-surface-3 px-4 py-2.5 text-base break-words whitespace-pre-wrap text-fg">
        {m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}
      </div>
    </div>
  );
}

function MessageList({ chatId, list }: { chatId: string; list: ChatMessage[] }) {
  const running = useAgent((s) => isChatRunning(s, chatId));
  return (
    <div className="flex flex-col gap-6">
      {list.map((m, i) =>
        m.role === 'user' ? (
          <UserMessage key={m.id} m={m} />
        ) : (
          <AssistantMessage
            key={m.id}
            m={m}
            chatId={chatId}
            live={running && i === list.length - 1}
            isLast={i === list.length - 1}
          />
        ),
      )}
    </div>
  );
}

// ─────────────────────────────────── Leerer Chat ───────────────────────────────────

const SUGGESTIONS: { icon: LucideIcon; text: string }[] = [
  { icon: ListChecks, text: 'Was sind die wichtigsten Probleme, und was sollte ich zuerst beheben?' },
  { icon: Files, text: 'Welche Seiten haben doppelte Titles oder Meta Descriptions?' },
  { icon: Unlink, text: 'Zeig mir alle defekten Links und von wo sie verlinkt sind.' },
  { icon: EyeOff, text: 'Welche wichtigen Seiten sind nicht indexierbar – und warum?' },
];

function Unavailable() {
  const status = useAgent((s) => s.status);
  const statusError = useAgent((s) => s.statusError);
  const text = statusError
    ? `Der Agent ist gerade nicht erreichbar (${statusError}).`
    : (status?.error ?? 'Der Agent ist nicht verfügbar.');
  return (
    <div className="flex w-full items-center gap-3 rounded-lg bg-warn-soft px-4 py-3 text-sm text-fg">
      <TriangleAlert {...IC} className="shrink-0 text-warn" />
      <p className="min-w-0 flex-1">{text}</p>
      <Button onClick={() => openSettings(true, 'agent')}>Agent-Einstellungen</Button>
    </div>
  );
}

function EmptyChat({ unavailable }: { unavailable: boolean }) {
  return (
    <div className="@container flex flex-1 flex-col items-center justify-center py-10">
      <Logo size={40} wordmark={false} />
      <h1 className="mt-5 text-center text-xl font-semibold text-fg">Was willst du über diesen Crawl wissen?</h1>
      <p className="mt-1.5 text-center text-sm text-fg-2">
        Der Agent fragt die Crawl-Daten direkt ab und belegt seine Antworten mit Zahlen.
      </p>
      <div className="mt-8 w-full max-w-[640px]">
        {unavailable ? (
          <Unavailable />
        ) : (
          <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s.text}
                type="button"
                onClick={() => void sendMessage(s.text)}
                className="flex items-start gap-2.5 rounded-lg border border-line p-3 text-left text-sm text-fg transition-colors duration-150 hover:bg-surface-2"
              >
                <s.icon {...IC} className="mt-0.5 shrink-0 text-fg-3" />
                <span>{s.text}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────── Eingabe ───────────────────────────────────

function CrawlChip() {
  const cfg = useStore((s) => s.serverConfig);
  const crawled = useStore((s) => s.stats.crawled);
  const status = useStore((s) => s.status);
  if (!cfg) return null;
  const host = hostOf(cfg.mode === 'list' ? (cfg.listUrls[0] ?? '') : cfg.startUrl) || 'URL-Liste';
  const state = status === 'running' ? ' · läuft' : status === 'paused' ? ' · pausiert' : '';
  return (
    <span className="inline-flex h-5 min-w-0 items-center gap-1 rounded-sm bg-surface-3 px-1.5 text-fg-2">
      <Globe size={12} strokeWidth={1.75} className="shrink-0" />
      <span className="truncate tnum">
        {host} · {fmtNum(crawled)} URLs{state}
      </span>
    </span>
  );
}

const LINE = 22; // Zeilenhöhe text-base
const MAX_LINES = 8;
const PAD_Y = 16; // pt-3 + pb-1 der Textarea

function Composer({ chatId, disabled }: { chatId: string | null; disabled: boolean }) {
  const draft = useAgent((s) => s.draft);
  const focusTick = useAgent((s) => s.focusTick);
  const creating = useAgent((s) => s.creating);
  const running = useAgent((s) => isChatRunning(s, chatId));
  const model = useAgent((s) => s.status?.settings.model ?? null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = LINE * MAX_LINES + PAD_Y;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [draft]);

  useEffect(() => {
    if (!disabled) ref.current?.focus();
  }, [focusTick, disabled]);

  const canSend = !!draft.trim() && !disabled && !running && !creating;
  const submit = () => {
    if (canSend) void sendMessage(draft);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    // Während einer IME-Komposition bestätigt Enter nur das Zeichen (Safari meldet dann keyCode 229).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  };

  return (
    <div className="rounded-xl border border-line-strong bg-surface shadow-card transition-colors duration-150 focus-within:border-accent">
      <textarea
        ref={ref}
        rows={1}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Frag etwas zu diesem Crawl"
        aria-label="Nachricht an den Agenten"
        className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-fg placeholder:text-fg-3 focus-visible:outline-none disabled:opacity-60"
      />
      <div className="flex items-center gap-2 pt-1 pr-2 pb-2 pl-3 text-2xs text-fg-3">
        <CrawlChip />
        <span className="ml-auto" />
        {model && (
          <button
            type="button"
            onClick={() => openSettings(true, 'agent')}
            title="Agent-Einstellungen"
            className="inline-flex h-6 min-w-0 items-center rounded-md px-1.5 text-2xs text-fg-3 transition-colors duration-150 hover:bg-surface-3 hover:text-fg"
          >
            <span className="truncate">{model}</span>
          </button>
        )}
        {running && chatId ? (
          <button
            type="button"
            aria-label="Antwort stoppen"
            title="Antwort stoppen"
            onClick={() => void stopAnswer(chatId)}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface text-fg transition-colors duration-150 hover:bg-surface-2"
          >
            <Square size={12} strokeWidth={2} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Senden"
            title="Senden (Enter)"
            disabled={!canSend}
            onClick={submit}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent transition-colors duration-150 hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-40"
          >
            <ArrowUp size={16} strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────── Gespräch ───────────────────────────────────

function Conversation({ narrow, onToggleList }: { narrow: boolean; onToggleList: () => void }) {
  const activeId = useAgent((s) => s.activeId);
  const list = useAgent((s) => (s.activeId ? s.messages[s.activeId] : undefined));
  const loadError = useAgent((s) => (s.activeId ? s.loadError[s.activeId] : undefined));
  const unavailable = useAgent((s) => !!s.statusError || s.status?.available === false);
  const title = useAgent((s) => s.chats.find((c) => c.id === s.activeId)?.title);
  const empty = !activeId || list?.length === 0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const toBottom = useCallback((smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // Neuer Chat geöffnet oder neue Nachricht: ans Ende.
  const count = list?.length ?? 0;
  useLayoutEffect(() => toBottom(false), [activeId, count, toBottom]);

  // Wächst der Inhalt (Stream), am Ende bleiben – solange der Nutzer nicht hochgescrollt hat.
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stick.current = bottom;
    setAtBottom(bottom);
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface">
      {narrow && (
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line px-2">
          <IconButton icon={PanelLeft} label="Chats anzeigen" onClick={onToggleList} />
          <span className="min-w-0 truncate text-sm text-fg-2">{title ?? 'Neuer Chat'}</span>
        </div>
      )}
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-6">
        <div
          ref={contentRef}
          className={clsx('mx-auto flex w-full max-w-[760px] flex-col', empty ? 'min-h-full' : narrow ? 'pt-6 pb-6' : 'pt-10 pb-6')}
        >
          {empty ? (
            <EmptyChat unavailable={unavailable} />
          ) : list && activeId ? (
            <MessageList chatId={activeId} list={list} />
          ) : loadError ? (
            <p className="py-10 text-center text-sm text-fg-2">
              Der Chat konnte nicht geladen werden <span className="text-fg-3">({loadError})</span>.
            </p>
          ) : null}
        </div>
      </div>
      <div className="shrink-0 px-6 pb-4">
        <div className="relative mx-auto w-full max-w-[760px]">
          {!atBottom && !empty && (
            <button
              type="button"
              aria-label="Nach unten"
              title="Nach unten"
              onClick={() => toBottom(true)}
              className="absolute -top-11 left-1/2 inline-flex size-8 -translate-x-1/2 animate-sd-fade items-center justify-center rounded-full border border-line-strong bg-surface text-fg-2 shadow-pop transition-colors duration-150 hover:text-fg"
            >
              <ArrowDown size={16} strokeWidth={1.75} />
            </button>
          )}
          {unavailable && !empty && (
            <div className="mb-2">
              <Unavailable />
            </div>
          )}
          <Composer chatId={activeId} disabled={unavailable} />
        </div>
      </div>
    </section>
  );
}

// ─────────────────────────────────── Ansicht ───────────────────────────────────

export function AgentView() {
  const narrow = useNarrow();
  const [listOpen, setListOpen] = useState(false);
  const online = useStore((s) => s.online);
  const statusNeedsCheck = useAgent((s) => !!s.statusError || !s.status?.available);
  const listRef = useRef<HTMLDivElement>(null);
  const closeList = useCallback(() => setListOpen(false), []);
  useClickOutside(listRef, closeList, narrow && listOpen);

  useEffect(() => {
    void refreshChats();
    const { activeId, streams } = useAgent.getState();
    if (activeId && !streams[activeId]) openChat(activeId);
  }, []);

  // Beim Öffnen und wenn der Server wieder erreichbar ist: Status neu holen; solange er fehlt, regelmäßig nachfragen.
  useEffect(() => {
    if (online) void loadStatus();
  }, [online]);
  useEffect(() => {
    if (!statusNeedsCheck) return;
    const t = setInterval(() => void loadStatus(), 5000);
    return () => clearInterval(t);
  }, [statusNeedsCheck]);

  useEffect(() => {
    if (!narrow) setListOpen(false);
  }, [narrow]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && narrow && listOpen) setListOpen(false);
  };

  return (
    <div className="relative flex h-full min-h-0" onKeyDown={onKey}>
      {(!narrow || listOpen) && (
        <div ref={listRef} className={clsx('flex', narrow && 'absolute inset-y-0 left-0 z-20')}>
          <ChatList overlay={narrow} onPicked={closeList} />
        </div>
      )}
      <Conversation narrow={narrow} onToggleList={() => setListOpen((o) => !o)} />
    </div>
  );
}
