/**
 * Steuerung des lokal installierten Pi-Agents (`pi --mode rpc`) als Kindprozess.
 *
 * - Pi finden (SD_PI → neben dem eigenen Node → übliche Orte → Login-Shell) und immer mit dem
 *   eigenen Node starten (aus der Mac-App ist PATH minimal, der Shebang fände kein node).
 * - Protokoll strikt nach rpc.md: JSONL, nur an LF trennen (kein readline), stdout laufend lesen,
 *   stderr getrennt sammeln.
 * - Abschottung: eigener Systemprompt, keine eingebauten Werkzeuge, keine Erweiterungs-, Skill-,
 *   Kontextdatei-, Prompt-Template-, Theme- und MCP-Suche, nur unsere Erweiterung, Werkzeug-
 *   Freigabeliste. Zugangsdaten und Modellkatalog des Nutzers (~/.pi/agent) bleiben in Benutzung.
 * - Pool: ein Prozess je Chat, höchstens drei, Leerlauf-Ende nach fünf Minuten.
 */
import { execFile, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentModel, AgentSettings, AgentThinking } from '../../shared/types.ts';
import { TOOL_DEFS } from './tool-defs.ts';

export const TOOL_NAMES = TOOL_DEFS.map((t) => t.name);
const SYSTEM_PROMPT_FILE = path.join(import.meta.dirname, 'system-prompt.md');
const EXTENSION_FILE = path.join(import.meta.dirname, 'pi-extension.ts');

export const MAX_PROCESSES = 3;
const IDLE_MS = 5 * 60_000;
const START_TIMEOUT_MS = 30_000;
const MODELS_TTL_MS = 5 * 60_000;
const STDERR_LINES = 40;

// ───────────────────────────── Pi finden ─────────────────────────────

export interface PiInstall {
  /** Gefundener Pfad (wie angegeben bzw. gefunden). */
  path: string;
  /** Ausführbares Programm und Argumente vor den Pi-Optionen. */
  command: string;
  prefix: string[];
  /** PATH-Ergänzung für Pi-Skripte, die selbst node suchen. */
  pathEnv: string;
}

function classify(found: string): PiInstall | null {
  let real: string;
  try {
    real = realpathSync(found);
  } catch {
    return null;
  }
  const pathEnv = [path.dirname(process.execPath), process.env.PATH ?? ''].filter(Boolean).join(path.delimiter);
  if (/\.(c|m)?js$/.test(real)) return { path: found, command: process.execPath, prefix: [real], pathEnv };
  let head = '';
  try {
    const fd = openSync(real, 'r');
    const buf = Buffer.alloc(200);
    const n = readSync(fd, buf, 0, 200, 0);
    closeSync(fd);
    head = buf.subarray(0, n).toString('latin1');
  } catch {
    return null;
  }
  // Node-Skript: mit unserem Node starten (nicht über den Shebang)
  if (head.startsWith('#!') && /\bnode\b/.test(head.split('\n')[0])) {
    return { path: found, command: process.execPath, prefix: [real], pathEnv };
  }
  // eigenständiges Programm oder Shell-Wrapper: direkt starten
  return { path: found, command: real, prefix: [], pathEnv };
}

/** Feste Orte (nur Dateiprüfungen, blockiert nicht). */
function findDirect(): PiInstall | null {
  const candidates = [
    process.env.SD_PI,
    path.join(path.dirname(process.execPath), 'pi'),
    '/opt/homebrew/bin/pi',
    '/usr/local/bin/pi',
    path.join(os.homedir(), '.local', 'bin', 'pi'),
  ].filter((p): p is string => !!p);
  for (const c of candidates) {
    const install = existsSync(c) ? classify(c) : null;
    if (install) return install;
  }
  return null;
}

/** Ergebnis der Suche über die Login-Shell (asynchron, damit der Crawler nie wartet). */
let shellResult: { path: string | null; at: number } | null = null;
let shellLookup: Promise<void> | null = null;

function lookupViaShell(): Promise<void> {
  shellLookup ??= new Promise((resolve) => {
    execFile('/bin/zsh', ['-lc', 'command -v pi'], { timeout: 8000 }, (_err, stdout) => {
      const line = String(stdout ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('/'))
        .pop();
      shellResult = { path: line && existsSync(line) ? line : null, at: Date.now() };
      shellLookup = null;
      resolve();
    });
  });
  return shellLookup;
}

/** Pi finden: SD_PI → neben dem eigenen Node → /opt/homebrew, /usr/local, ~/.local → `zsh -lc 'command -v pi'`. */
export async function locatePi(): Promise<PiInstall | null> {
  const direct = findDirect();
  if (direct) return direct;
  if (!shellResult || Date.now() - shellResult.at > 60_000) await lookupViaShell();
  return shellResult?.path ? classify(shellResult.path) : null;
}

const versionCache = new Map<string, string>();

export function piVersion(install: PiInstall): Promise<string | null> {
  const cached = versionCache.get(install.path);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    execFile(
      install.command,
      [...install.prefix, '--version'],
      { timeout: 15_000, env: { ...process.env, PATH: install.pathEnv } },
      (err, stdout) => {
        const m = /\d+\.\d+\.\d+[\w.-]*/.exec(String(stdout ?? ''));
        if (err || !m) return resolve(null);
        versionCache.set(install.path, m[0]);
        resolve(m[0]);
      },
    );
  });
}

// ───────────────────────────── Prozess ─────────────────────────────

export interface PiPaths {
  dataDir: string;
  workspace: string;
  sessions: string;
  apiUrl: string;
}

export interface PiStartOptions {
  /** Pi-Sitzung (= Chat-ID); null = flüchtig (z. B. nur Modelliste). */
  sessionId: string | null;
  settings: AgentSettings | null;
}

/** Die Pi-Optionen. Warum welche: siehe Kopfkommentar und Bericht. */
export function piArgs(paths: PiPaths, opts: PiStartOptions): string[] {
  const args = [
    '--mode', 'rpc',
    '--system-prompt', SYSTEM_PROMPT_FILE,
    '--no-extensions', '--extension', EXTENSION_FILE,
    '--no-builtin-tools', '--tools', TOOL_NAMES.join(','),
    '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files',
    '--no-approve', '--offline',
  ];
  if (opts.sessionId) args.push('--session-dir', paths.sessions, '--session-id', opts.sessionId);
  else args.push('--no-session');
  if (opts.settings) {
    args.push('--provider', opts.settings.provider, '--model', opts.settings.model, '--thinking', opts.settings.thinking);
  }
  return args;
}

export interface RpcResponse {
  id?: string;
  type: 'response';
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export type PiEvent = { type: string; [key: string]: unknown };

export class PiProcess {
  readonly key: string;
  /** Modell und Thinking, mit denen der Prozess gerade arbeitet. */
  settings: AgentSettings | null;
  busy = false;
  lastUsed = Date.now();
  exited = false;
  exitCode: number | null = null;
  onEvent: ((ev: PiEvent) => void) | null = null;
  private readonly exitListeners = new Set<() => void>();
  private readonly child: ChildProcessWithoutNullStreams;
  private buf: Buffer = Buffer.alloc(0);
  private readonly pending = new Map<string, { resolve: (r: RpcResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 1;
  private readonly stderrLines: string[] = [];
  private stderrRest = '';
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(install: PiInstall, paths: PiPaths, opts: PiStartOptions, key: string) {
    this.key = key;
    this.settings = opts.settings;
    mkdirSync(paths.workspace, { recursive: true });
    mkdirSync(paths.sessions, { recursive: true });
    this.child = spawn(install.command, [...install.prefix, ...piArgs(paths, opts)], {
      cwd: paths.workspace,
      env: { ...process.env, PATH: install.pathEnv, SD_DATA_DIR: paths.dataDir, SD_AGENT_API: paths.apiUrl },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => this.onStderr(chunk));
    this.child.stdin.on('error', () => {}); // Pi weg: exit-Handler räumt auf
    this.child.on('error', (err) => {
      this.stderrLines.push(`Start fehlgeschlagen: ${err.message}`);
      this.onExit(null);
    });
    this.child.on('exit', (code) => this.onExit(code));
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  private onStdout(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let start = 0;
    let nl: number;
    while ((nl = this.buf.indexOf(0x0a, start)) >= 0) {
      let end = nl;
      if (end > start && this.buf[end - 1] === 0x0d) end--;
      const line = this.buf.toString('utf8', start, end);
      start = nl + 1;
      if (line.trim()) this.onLine(line);
    }
    this.buf = start >= this.buf.length ? Buffer.alloc(0) : this.buf.subarray(start);
  }

  private onLine(line: string): void {
    let rec: PiEvent;
    try {
      rec = JSON.parse(line) as PiEvent;
    } catch {
      this.pushStderr(`[stdout] ${line.slice(0, 300)}`);
      return;
    }
    if (rec.type === 'response') {
      const r = rec as unknown as RpcResponse;
      const p = r.id ? this.pending.get(r.id) : undefined;
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(r.id!);
        p.resolve(r);
      } else if (!r.success) {
        this.pushStderr(`[rpc] ${r.command}: ${r.error ?? 'Fehler'}`);
      }
      return;
    }
    if (rec.type === 'extension_ui_request') {
      // Unsere Erweiterung fragt nie nach; Dialoge sicherheitshalber ablehnen, damit Pi nicht wartet.
      const method = String(rec.method ?? '');
      if (['select', 'confirm', 'input', 'editor'].includes(method)) {
        this.write({ type: 'extension_ui_response', id: rec.id, cancelled: true });
      }
      return;
    }
    this.onEvent?.(rec);
  }

  private pushStderr(line: string): void {
    this.stderrLines.push(line);
    if (this.stderrLines.length > STDERR_LINES) this.stderrLines.shift();
  }

  private onStderr(chunk: Buffer): void {
    const text = this.stderrRest + chunk.toString('utf8');
    const lines = text.split('\n');
    this.stderrRest = lines.pop() ?? '';
    for (const l of lines) if (l.trim()) this.pushStderr(l.trimEnd());
  }

  /** Letzte stderr-Zeilen (für Fehlermeldungen). */
  stderrTail(n = 6): string {
    const lines = [...this.stderrLines, ...(this.stderrRest.trim() ? [this.stderrRest.trim()] : [])];
    return lines
      .filter((l) => !/^Warning: No project session found/.test(l))
      .slice(-n)
      .join('\n');
  }

  private onExit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const err = new Error(`Pi wurde beendet${code !== null ? ` (Code ${code})` : ''}.`);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    for (const l of this.exitListeners) l();
  }

  onExitOnce(fn: () => void): () => void {
    if (this.exited) {
      fn();
      return () => {};
    }
    this.exitListeners.add(fn);
    return () => this.exitListeners.delete(fn);
  }

  private write(obj: unknown): void {
    if (this.exited || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  /** Sendet einen Befehl und wartet auf die passende Antwort (per ID zugeordnet). */
  request(cmd: Record<string, unknown>, timeoutMs = 30_000): Promise<RpcResponse> {
    if (this.exited) return Promise.reject(new Error('Pi läuft nicht mehr.'));
    const id = `sd-${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pi hat auf „${String(cmd.type)}“ nicht innerhalb von ${Math.round(timeoutMs / 1000)} s geantwortet.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ ...cmd, id });
    });
  }

  /** Wie request, wirft aber bei success: false. */
  async call<T = unknown>(cmd: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const r = await this.request(cmd, timeoutMs);
    if (!r.success) throw new Error(r.error ?? `${String(cmd.type)} fehlgeschlagen`);
    return r.data as T;
  }

  /** Wartet, bis Pi Befehle annimmt. */
  async ready(): Promise<void> {
    try {
      await this.call({ type: 'get_state' }, START_TIMEOUT_MS);
    } catch (err) {
      const tail = this.stderrTail();
      this.kill();
      throw new Error(`Pi ließ sich nicht starten: ${(err as Error).message}${tail ? `\n${tail}` : ''}`);
    }
  }

  /** Modell und Thinking umstellen (gilt ab der nächsten Nachricht). */
  async applySettings(s: AgentSettings): Promise<void> {
    const cur = this.settings;
    if (!cur || cur.provider !== s.provider || cur.model !== s.model) {
      await this.call({ type: 'set_model', provider: s.provider, modelId: s.model });
      // set_model setzt Thinking auf Pis Standard zurück → immer danach setzen
      await this.call({ type: 'set_thinking_level', level: s.thinking });
    } else if (cur.thinking !== s.thinking) {
      await this.call({ type: 'set_thinking_level', level: s.thinking });
    }
    this.settings = { ...s };
  }

  scheduleIdle(onIdle: () => void): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.busy) onIdle();
    }, IDLE_MS);
    this.idleTimer.unref();
  }

  /** Geordnet beenden: stdin schließen (Pi fährt herunter), notfalls SIGTERM, dann SIGKILL. */
  close(): void {
    if (this.exited) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.child.stdin.end();
    const term = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGTERM');
    }, 3000);
    const kill = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGKILL');
    }, 8000);
    term.unref();
    kill.unref();
  }

  /** Sofort beenden (Abbruch ohne Reaktion, Herunterfahren). */
  kill(): void {
    if (this.exited) return;
    try {
      this.child.stdin.end();
    } catch {
      // egal
    }
    this.child.kill('SIGTERM');
    const kill = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGKILL');
    }, 3000);
    kill.unref();
  }
}

// ───────────────────────────── Pool ─────────────────────────────

export class PoolFullError extends Error {}

export class PiPool {
  private readonly procs = new Map<string, PiProcess>();
  private readonly paths: PiPaths;

  constructor(paths: PiPaths) {
    this.paths = paths;
  }

  get(chatId: string): PiProcess | undefined {
    const p = this.procs.get(chatId);
    return p && !p.exited ? p : undefined;
  }

  /** Prozess für einen Chat (läuft er schon, wird er wiederverwendet), Modell eingestellt, bereit. */
  async acquire(chatId: string, settings: AgentSettings): Promise<PiProcess> {
    const existing = this.get(chatId);
    if (existing) {
      existing.busy = true;
      existing.lastUsed = Date.now();
      try {
        await existing.applySettings(settings);
      } catch (err) {
        existing.busy = false;
        throw err;
      }
      return existing;
    }
    const install = await locatePi();
    if (!install) throw new Error(PI_MISSING);
    if (this.get(chatId)) return this.acquire(chatId, settings);
    this.makeRoom();
    const proc = new PiProcess(install, this.paths, { sessionId: chatId, settings }, chatId);
    proc.busy = true;
    this.procs.set(chatId, proc);
    proc.onExitOnce(() => {
      if (this.procs.get(chatId) === proc) this.procs.delete(chatId);
    });
    await proc.ready();
    return proc;
  }

  /** Höchstens MAX_PROCESSES: den am längsten untätigen beenden. */
  private makeRoom(): void {
    const alive = [...this.procs.values()].filter((p) => !p.exited);
    if (alive.length < MAX_PROCESSES) return;
    const idle = alive.filter((p) => !p.busy).sort((a, b) => a.lastUsed - b.lastUsed);
    if (!idle.length) throw new PoolFullError('Es antworten gerade schon drei Chats gleichzeitig. Bitte warten, bis eine Antwort fertig ist.');
    this.close(idle[0].key);
  }

  release(proc: PiProcess): void {
    proc.busy = false;
    proc.lastUsed = Date.now();
    proc.onEvent = null;
    proc.scheduleIdle(() => this.close(proc.key));
  }

  close(chatId: string): void {
    const p = this.procs.get(chatId);
    if (!p) return;
    this.procs.delete(chatId);
    p.close();
  }

  killAll(): void {
    for (const p of this.procs.values()) p.kill();
    this.procs.clear();
  }

  pids(): number[] {
    return [...this.procs.values()].map((p) => p.pid).filter((n): n is number => typeof n === 'number');
  }
}

// ───────────────────────────── Modelle ─────────────────────────────

export const PI_MISSING =
  'Pi ist nicht installiert. Im Terminal installieren mit „npm install -g @earendil-works/pi-coding-agent“, ' +
  'dann „pi“ starten und mit „/login“ einen Anbieter einrichten (oder einen API-Schlüssel hinterlegen).';

interface PiModel {
  provider: string;
  id: string;
  contextWindow?: number;
  reasoning?: boolean;
}

let modelsCache: { models: AgentModel[]; at: number } | null = null;
let modelsLoading: Promise<AgentModel[]> | null = null;

/** Modelle der Anbieter, für die in Pi Zugangsdaten hinterlegt sind (per RPC, zwischengespeichert). */
export function listModels(paths: PiPaths, force = false): Promise<AgentModel[]> {
  if (!force && modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return Promise.resolve(modelsCache.models);
  if (modelsLoading) return modelsLoading;
  modelsLoading = (async () => {
    const install = await locatePi();
    if (!install) {
      modelsLoading = null;
      throw new Error(PI_MISSING);
    }
    const proc = new PiProcess(install, paths, { sessionId: null, settings: null }, 'models');
    try {
      const data = await proc.call<{ models: PiModel[] }>({ type: 'get_available_models' }, START_TIMEOUT_MS);
      const models = (data.models ?? []).map((m) => ({
        provider: m.provider,
        id: m.id,
        contextWindow: m.contextWindow ?? 0,
        thinking: !!m.reasoning,
      }));
      modelsCache = { models, at: Date.now() };
      return models;
    } catch (err) {
      const tail = proc.stderrTail();
      throw new Error(`${(err as Error).message}${tail ? `\n${tail}` : ''}`);
    } finally {
      proc.close();
      modelsLoading = null;
    }
  })();
  return modelsLoading;
}

/** Eingestelltes Modell, wenn verfügbar – sonst ein sinnvoller Ersatz. */
export function effectiveSettings(s: AgentSettings, models: AgentModel[], fallback: AgentSettings): AgentSettings {
  if (!models.length || models.some((m) => m.provider === s.provider && m.id === s.model)) return s;
  const pick =
    models.find((m) => m.provider === fallback.provider && m.id === fallback.model) ??
    models.find((m) => m.provider === s.provider) ??
    models[0];
  return { provider: pick.provider, model: pick.id, thinking: s.thinking as AgentThinking };
}
