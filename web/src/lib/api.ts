import type {
  AgentSettings,
  AgentStatus,
  ChatDetail,
  ChatSummary,
  CrawlConfig,
  McpInfo,
  SavedCrawl,
  SyncResponse,
  UrlDetail,
} from '../../../shared/types.ts';

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Server nicht erreichbar');
  }
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

/** Fehlermeldung aus einer Antwort mit HTTP 4xx/5xx. */
export async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string };
    if (j?.error) return j.error;
  } catch {
    if (res.status >= 500) return 'Server nicht erreichbar';
  }
  return `Fehler ${res.status}`;
}

export const api = {
  sync: (since: number, crawl: string | null) =>
    req<SyncResponse>('GET', `/sync?since=${since}&crawl=${encodeURIComponent(crawl ?? '')}`),
  start: (config: CrawlConfig) => req<{ crawlId: string }>('POST', '/crawl/start', { config }),
  pause: () => req<{ ok: true }>('POST', '/crawl/pause'),
  resume: () => req<{ ok: true }>('POST', '/crawl/resume'),
  stop: () => req<{ ok: true }>('POST', '/crawl/stop'),
  clear: () => req<{ ok: true }>('POST', '/crawl/clear'),
  detail: (id: number) => req<UrlDetail>('GET', `/url/${id}`),
  crawls: () => req<SavedCrawl[]>('GET', '/crawls'),
  load: (id: string) => req<{ ok: true }>('POST', `/crawls/${encodeURIComponent(id)}/load`),
  remove: (id: string) => req<{ ok: true }>('DELETE', `/crawls/${encodeURIComponent(id)}`),
  mcpInfo: () => req<McpInfo>('GET', '/mcp'),
};

const chat = (id: string) => `/agent/chats/${encodeURIComponent(id)}`;

export const agentApi = {
  status: () => req<AgentStatus>('GET', '/agent/status'),
  saveSettings: (settings: AgentSettings) => req<AgentSettings>('PUT', '/agent/settings', settings),
  chats: () => req<ChatSummary[]>('GET', '/agent/chats'),
  create: () => req<ChatSummary>('POST', '/agent/chats'),
  chat: (id: string) => req<ChatDetail>('GET', chat(id)),
  rename: (id: string, title: string) => req<ChatSummary>('PATCH', chat(id), { title }),
  remove: (id: string) => req<{ ok: true }>('DELETE', chat(id)),
  abort: (id: string) => req<{ ok: true }>('POST', `${chat(id)}/abort`),
  /** Pfad für POST (NDJSON-Stream), ohne /api-Präfix. */
  messagesPath: (id: string) => `/api${chat(id)}/messages`,
};

export const LINKS_CSV_URL = '/api/export/links.csv?sep=;';
