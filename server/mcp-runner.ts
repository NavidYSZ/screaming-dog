/**
 * Führt ein lesendes Werkzeug (agent/tools.ts) für den MCP-Endpunkt in einem eigenen Prozess aus.
 * mcp.ts startet diese Datei je Aufruf mit fork(), schickt den Auftrag per IPC und beendet den
 * Prozess nach Ablauf des Zeitlimits mit SIGKILL.
 *
 * Warum ein Prozess und kein Worker-Thread: SQLite rechnet eine Abfrage synchron in einem Stück,
 * und node:sqlite hat kein Interrupt. worker.terminate() wirkt erst, wenn die Abfrage fertig ist,
 * und hält bis dahin sogar process.exit() des Servers auf. Ein Prozess lässt sich sofort beenden.
 */
import { runTool } from './agent/tools.ts';

interface Job {
  name: string;
  args: Record<string, unknown>;
  dataDir: string;
  /** Im Hauptprozess ermittelte ID des in der App geöffneten Crawls. */
  openCrawl: string | null;
}

process.once('message', async (job: Job) => {
  const result = await runTool(job.name, job.args, { dataDir: job.dataDir, currentCrawl: async () => job.openCrawl });
  process.send?.(result, () => process.exit(0));
});

// Server weg (z. B. abgestürzt): nicht weiterlaufen
process.once('disconnect', () => process.exit(0));
