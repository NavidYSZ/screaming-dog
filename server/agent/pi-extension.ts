/**
 * Pi-Erweiterung von Screaming Dog: registriert die fünf Daten-Werkzeuge des Agents.
 * Pi lädt diese Datei mit seinem eigenen Loader (`pi -e …/pi-extension.ts`); die Logik steckt
 * in tools.ts. Der Server übergibt per Umgebung:
 *   SD_DATA_DIR   – Datenordner mit crawls/<id>.db
 *   SD_AGENT_API  – Adresse des Servers, z. B. http://127.0.0.1:4400 (für den geöffneten Crawl)
 *
 * Bewusst ohne Import aus Pi-Paketen (keine Abhängigkeit); die Definitionen stehen in tool-defs.ts.
 */
import { TOOL_DEFS } from './tool-defs.ts';
import { runTool } from './tools.ts';
import type { ToolEnv, ToolName } from './tools.ts';

interface PiToolResult {
  content: { type: 'text'; text: string }[];
  details: { ok: boolean; summary: string; preview: string };
  isError?: boolean;
}

interface PiToolDefinition {
  name: ToolName;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<PiToolResult>;
}

interface PiExtensionApi {
  registerTool: (tool: PiToolDefinition) => void;
}

const env: ToolEnv = {
  dataDir: process.env.SD_DATA_DIR ?? '',
  currentCrawl: async () => {
    const base = process.env.SD_AGENT_API;
    if (!base) throw new Error('SD_AGENT_API fehlt');
    const res = await fetch(`${base}/api/agent/context`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { crawlId: string | null }).crawlId ?? null;
  },
};

export default function screamingDogTools(pi: PiExtensionApi): void {
  for (const tool of TOOL_DEFS) {
    pi.registerTool({
      ...tool,
      execute: async (_toolCallId, params) => {
        const result = await runTool(tool.name, params ?? {}, env);
        return {
          content: [{ type: 'text', text: result.text }],
          details: { ok: result.ok, summary: result.summary, preview: result.preview },
          ...(result.ok ? {} : { isError: true }),
        };
      },
    });
  }
}
