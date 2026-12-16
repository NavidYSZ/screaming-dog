/**
 * Anzeige-Speicherung des Agents: <Datenordner>/agent/agent.db (SQLite).
 * Chats, Nachrichten (als ChatMessage-JSON, genau das, was gestreamt wurde) und Einstellungen.
 * Das Gedächtnis des Agents selbst liegt in Pis Sitzungsdateien (agent/sessions).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_AGENT_SETTINGS } from '../../shared/types.ts';
import type { AgentSettings, AgentThinking, ChatMessage } from '../../shared/types.ts';

export const NEW_CHAT_TITLE = 'Neuer Chat';
const THINKING: AgentThinking[] = ['off', 'low', 'medium', 'high'];

export interface ChatRow {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  crawlId: string | null;
  crawlHost: string | null;
}

interface ChatDbRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  crawl_id: string | null;
  crawl_host: string | null;
}

const toChat = (r: ChatDbRow): ChatRow => ({
  id: r.id,
  title: r.title,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  crawlId: r.crawl_id,
  crawlHost: r.crawl_host,
});

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS chats (
    id          TEXT    PRIMARY KEY,           -- zugleich die Pi-Sitzungs-ID
    title       TEXT    NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    crawl_id    TEXT,
    crawl_host  TEXT
  );
  CREATE TABLE IF NOT EXISTS messages (
    seq      INTEGER PRIMARY KEY,
    id       TEXT    NOT NULL UNIQUE,
    chat_id  TEXT    NOT NULL,
    data     TEXT    NOT NULL,                 -- ChatMessage als JSON
    pending  INTEGER NOT NULL DEFAULT 0        -- 1 = Antwort lief noch, als zuletzt gespeichert wurde
  );
  CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, seq);
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

export function isValidSettings(v: unknown): v is AgentSettings {
  const s = v as AgentSettings | null;
  return (
    !!s &&
    typeof s.provider === 'string' &&
    s.provider.trim() !== '' &&
    typeof s.model === 'string' &&
    s.model.trim() !== '' &&
    THINKING.includes(s.thinking)
  );
}

/** Kürzt die erste Nutzer-Nachricht an einer Wortgrenze auf höchstens ~48 Zeichen. */
export function deriveTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return NEW_CHAT_TITLE;
  if (t.length <= 48) return t;
  const cutAt = t.lastIndexOf(' ', 47);
  return `${(cutAt >= 20 ? t.slice(0, cutAt) : t.slice(0, 47)).replace(/[\s,.;:!?–-]+$/, '')}…`;
}

export class ChatStore {
  private readonly db: DatabaseSync;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'agent.db'), { timeout: 2000 });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  /** Antworten, die beim letzten Beenden noch liefen, als abgebrochen markieren. */
  recoverPending(message: string): void {
    const rows = this.db.prepare('SELECT id, data FROM messages WHERE pending = 1').all() as { id: string; data: string }[];
    const update = this.db.prepare('UPDATE messages SET data = ?, pending = 0 WHERE id = ?');
    for (const r of rows) {
      const m = JSON.parse(r.data) as ChatMessage;
      m.error ??= message;
      update.run(JSON.stringify(m), r.id);
    }
  }

  // ───────────────────────────── Chats ─────────────────────────────

  list(): ChatRow[] {
    return (this.db.prepare('SELECT * FROM chats ORDER BY updated_at DESC').all() as unknown as ChatDbRow[]).map(toChat);
  }

  get(id: string): ChatRow | null {
    const r = this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatDbRow | undefined;
    return r ? toChat(r) : null;
  }

  create(): ChatRow {
    const now = Date.now();
    const chat: ChatRow = { id: randomUUID(), title: NEW_CHAT_TITLE, createdAt: now, updatedAt: now, crawlId: null, crawlHost: null };
    this.db
      .prepare('INSERT INTO chats (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(chat.id, chat.title, chat.createdAt, chat.updatedAt);
    return chat;
  }

  /** Umbenennen ändert die Reihenfolge der Chat-Liste nicht (updated_at bleibt). */
  rename(id: string, title: string): void {
    this.db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id);
  }

  /** Neue Nachricht: Crawl-Bezug und Zeit aktualisieren. */
  touch(id: string, crawlId: string | null, crawlHost: string | null): void {
    this.db.prepare('UPDATE chats SET crawl_id = ?, crawl_host = ?, updated_at = ? WHERE id = ?').run(crawlId, crawlHost, Date.now(), id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE chat_id = ?').run(id);
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }

  hasMessages(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM messages WHERE chat_id = ? LIMIT 1').get(id);
  }

  // ───────────────────────────── Nachrichten ─────────────────────────────

  messages(chatId: string): ChatMessage[] {
    return (this.db.prepare('SELECT data FROM messages WHERE chat_id = ? ORDER BY seq').all(chatId) as { data: string }[]).map(
      (r) => JSON.parse(r.data) as ChatMessage,
    );
  }

  saveMessage(chatId: string, message: ChatMessage, pending = false): void {
    this.db
      .prepare(
        `INSERT INTO messages (id, chat_id, data, pending) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data, pending = excluded.pending`,
      )
      .run(message.id, chatId, JSON.stringify(message), pending ? 1 : 0);
  }

  // ───────────────────────────── Einstellungen ─────────────────────────────

  getSettings(): AgentSettings {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = 'agent'").get() as { value: string } | undefined;
    if (r) {
      try {
        const s = JSON.parse(r.value) as unknown;
        if (isValidSettings(s)) return { provider: s.provider, model: s.model, thinking: s.thinking };
      } catch {
        // kaputter Eintrag → Standard
      }
    }
    return { ...DEFAULT_AGENT_SETTINGS };
  }

  setSettings(s: AgentSettings): void {
    this.db
      .prepare(`INSERT INTO settings (key, value) VALUES ('agent', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .run(JSON.stringify({ provider: s.provider, model: s.model, thinking: s.thinking }));
  }
}
