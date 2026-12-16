import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { ChevronsUpDown, X } from 'lucide-react';
import { MAX_URLS_HARD_LIMIT, USER_AGENTS, type AgentModel, type AgentThinking, type McpInfo } from '../../../shared/types.ts';
import { loadStatus, saveSettings, useAgent } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { fmtNum } from '../lib/format.ts';
import { openSettings, resetConfig, setSettingsTab, updateConfig, useStore, type SettingsTab } from '../lib/store.ts';
import { CodeBlock, CopyButton } from './Markdown.tsx';
import { Badge, Button, Dot, IconButton, Segmented, Toggle, inputCls, useClickOutside, useEscape } from './ui.tsx';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-5 last:border-b-0">
      <h3 className="mb-4 text-2xs font-medium tracking-wider text-fg-3 uppercase">{title}</h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function Field({ label, help, htmlFor, children }: { label: string; help?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 pt-1.5">
        <label htmlFor={htmlFor} className="block text-sm text-fg">
          {label}
        </label>
        {help && <p className="mt-0.5 text-xs text-fg-3">{help}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function ToggleField({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-fg">{label}</p>
        {help && <p className="mt-0.5 text-xs text-fg-3">{help}</p>}
      </div>
      <div className="shrink-0 pt-0.5">
        <Toggle checked={checked} onChange={onChange} label={label} />
      </div>
    </div>
  );
}

function NumberField({
  id,
  value,
  onChange,
  min,
  max,
  nullable,
  placeholder,
}: {
  id?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  min: number;
  max: number;
  nullable?: boolean;
  placeholder?: string;
}) {
  const show = (v: number | null) => (v === null ? '' : String(v));
  const [text, setText] = useState(show(value));
  useEffect(() => setText(show(value)), [value]);

  const t = text.trim();
  const n = Number(t);
  const valid = t === '' ? !!nullable : Number.isInteger(n) && n >= min && n <= max;

  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={text}
      placeholder={placeholder}
      aria-invalid={!valid}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const s = raw.trim();
        if (s === '') {
          if (nullable) onChange(null);
          return;
        }
        const v = Number(s);
        if (Number.isInteger(v) && v >= min && v <= max) onChange(v);
      }}
      onBlur={() => setText(show(value))}
      className={clsx(inputCls, 'w-28 text-right tnum', !valid && 'border-err')}
    />
  );
}

function invalidPatterns(lines: string[]): string[] {
  return lines.filter((l) => {
    try {
      new RegExp(l);
      return false;
    } catch {
      return true;
    }
  });
}

function PatternField({
  label,
  help,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  help: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
}) {
  const id = useId();
  const [text, setText] = useState(value.join('\n'));
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const bad = invalidPatterns(lines);
  const good = lines.filter((l) => !bad.includes(l));

  // Externe Änderungen (Zurücksetzen) übernehmen, ohne laufende Eingaben zu überschreiben.
  useEffect(() => {
    if (value.join('\n') !== good.join('\n')) setText(value.join('\n'));
  }, [value]); // bewusst nur bei Änderungen von außen

  return (
    <div>
      <label htmlFor={id} className="block text-sm text-fg">
        {label}
      </label>
      <p className="mt-0.5 text-xs text-fg-3">{help}</p>
      <textarea
        id={id}
        rows={3}
        spellCheck={false}
        value={text}
        placeholder={placeholder}
        aria-invalid={bad.length > 0}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          const ls = t
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          const b = invalidPatterns(ls);
          onChange(ls.filter((l) => !b.includes(l)));
        }}
        className={clsx(
          'mt-2 block w-full resize-y rounded-md border bg-surface px-2.5 py-2 font-mono text-xs leading-5 text-fg placeholder:text-fg-3',
          bad.length ? 'border-err' : 'border-line-strong',
        )}
      />
      {bad.length > 0 && (
        <p className="mt-1 text-xs text-err">
          Ungültige Regex (wird ignoriert): <span className="font-mono">{bad.join(', ')}</span>
        </p>
      )}
    </div>
  );
}

function UserAgentField() {
  const ua = useStore((s) => s.config.userAgent);
  const preset = USER_AGENTS.find((u) => u.value === ua);
  const [custom, setCustom] = useState(!preset);
  const id = useId();

  return (
    <div>
      <label htmlFor={id} className="sr-only">
        User-Agent
      </label>
      <select
        id={id}
        value={custom ? 'custom' : (preset?.id ?? 'custom')}
        onChange={(e) => {
          if (e.target.value === 'custom') {
            setCustom(true);
            return;
          }
          const p = USER_AGENTS.find((u) => u.id === e.target.value);
          if (p) {
            setCustom(false);
            updateConfig({ userAgent: p.value });
          }
        }}
        className={clsx(inputCls, 'w-full pr-8')}
      >
        {USER_AGENTS.map((u) => (
          <option key={u.id} value={u.id}>
            {u.label}
          </option>
        ))}
        <option value="custom">Eigener…</option>
      </select>
      {custom ? (
        <input
          type="text"
          spellCheck={false}
          aria-label="Eigener User-Agent"
          value={ua}
          onChange={(e) => updateConfig({ userAgent: e.target.value })}
          placeholder="Mozilla/5.0 …"
          className={clsx(inputCls, 'mt-2 w-full font-mono text-xs')}
        />
      ) : (
        <p className="mt-1.5 truncate font-mono text-2xs text-fg-3" title={ua}>
          {ua}
        </p>
      )}
    </div>
  );
}

// ─────────────────────────────────── Agent ───────────────────────────────────

function fmtContext(n: number): string {
  if (!n) return '';
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`.replace('.', ',');
  return `${Math.round(n / 1000)}K`;
}

function ModelPicker({ models, value, onPick }: { models: AgentModel[]; value: string; onPick: (m: AgentModel) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const close = useCallback(() => setOpen(false), []);
  useClickOutside(ref, close, open);

  const q = query.trim().toLowerCase();
  const shown = q ? models.filter((m) => m.id.toLowerCase().includes(q)) : models;

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi, open]);

  const show = () => {
    setQuery('');
    setHi(Math.max(0, models.findIndex((m) => m.id === value)));
    setOpen(true);
  };
  const pick = (m: AgentModel) => {
    onPick(m);
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div ref={ref} className="relative">
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label="Modell"
        spellCheck={false}
        autoComplete="off"
        value={open ? query : value}
        placeholder={open ? 'Modell suchen' : 'Modell wählen'}
        onFocus={show}
        onClick={() => !open && show()}
        onChange={(e) => {
          setQuery(e.target.value);
          setHi(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) show();
            else setHi((i) => Math.min(shown.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter' && open) {
            e.preventDefault();
            if (shown[hi]) pick(shown[hi]);
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          } else if (e.key === 'Tab') {
            setOpen(false);
          }
        }}
        className={clsx(inputCls, 'w-full pr-8 font-mono text-xs')}
      />
      <ChevronsUpDown size={14} strokeWidth={1.75} className="pointer-events-none absolute top-2 right-2.5 text-fg-3" />
      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-full z-10 mt-1 max-h-[300px] animate-sd-pop overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-pop"
        >
          {shown.map((m, i) => (
            <li
              key={m.id}
              data-i={i}
              role="option"
              aria-selected={m.id === value}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setHi(i)}
              onClick={() => pick(m)}
              className={clsx(
                'flex h-8 cursor-pointer items-center gap-2 rounded-md px-2',
                i === hi && 'bg-surface-3',
                m.id === value ? 'text-accent-fg' : 'text-fg',
              )}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{m.id}</span>
              {m.thinking && <Badge>Thinking</Badge>}
              <span className="w-10 shrink-0 text-right text-2xs text-fg-3 tnum">{fmtContext(m.contextWindow)}</span>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2 py-1.5 text-xs text-fg-3">Kein Modell gefunden</li>}
        </ul>
      )}
    </div>
  );
}

const THINKING: { id: AgentThinking; label: string }[] = [
  { id: 'off', label: 'Aus' },
  { id: 'low', label: 'Niedrig' },
  { id: 'medium', label: 'Mittel' },
  { id: 'high', label: 'Hoch' },
];

function Stacked({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm text-fg">{label}</p>
      <div className="mt-2">{children}</div>
      {help && <p className="mt-1.5 text-xs text-fg-3">{help}</p>}
    </div>
  );
}

function AgentPanel() {
  const status = useAgent((s) => s.status);
  const statusError = useAgent((s) => s.statusError);
  const providerId = useId();
  useEffect(() => {
    void loadStatus();
  }, []);

  const models = status?.models ?? [];
  const settings = status?.settings;
  const providers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of models) counts.set(m.provider, (counts.get(m.provider) ?? 0) + 1);
    return [...counts].map(([id, count]) => ({ id, count }));
  }, [models]);
  const providerModels = models.filter((m) => m.provider === settings?.provider);
  const model = providerModels.find((m) => m.id === settings?.model);

  let line: ReactNode;
  if (statusError) {
    line = (
      <>
        <Dot tone="err" className="mt-[7px]" />
        <span>Der Agent ist nicht erreichbar ({statusError}).</span>
      </>
    );
  } else if (!status) {
    line = <span className="text-fg-3">Prüfe Pi-Agent …</span>;
  } else if (status.available) {
    line = (
      <>
        <Dot tone="ok" className="mt-[7px]" />
        <span title={status.path ?? undefined}>Pi-Agent {status.version ?? ''} gefunden</span>
      </>
    );
  } else {
    line = (
      <>
        <Dot tone="warn" className="mt-[7px]" />
        <span>{status.error ?? 'Pi-Agent nicht gefunden.'}</span>
      </>
    );
  }

  return (
    <>
      <Group title="Status">
        <div>
          <p className="flex items-start gap-2 text-sm text-fg">{line}</p>
          <p className="mt-2 text-xs text-fg-3">
            Anbieter und Zugangsdaten verwaltet Pi. Weitere Anbieter richtest du in Pi ein (im Terminal{' '}
            <code className="rounded-sm bg-surface-3 px-1 font-mono text-2xs text-fg-2">pi</code> starten und{' '}
            <code className="rounded-sm bg-surface-3 px-1 font-mono text-2xs text-fg-2">/login</code> eingeben).
          </p>
        </div>
      </Group>

      {status?.available && settings && (
        <Group title="Modell">
          {providers.length === 0 ? (
            <p className="text-sm text-fg-2">Keine Modelle gefunden. Richte in Pi zuerst einen Anbieter ein.</p>
          ) : (
            <>
              <div>
                <label htmlFor={providerId} className="block text-sm text-fg">
                  Anbieter
                </label>
                <select
                  id={providerId}
                  value={settings.provider}
                  onChange={(e) => {
                    const first = models.find((m) => m.provider === e.target.value);
                    if (first) void saveSettings({ provider: first.provider, model: first.id });
                  }}
                  className={clsx(inputCls, 'mt-2 w-full pr-8')}
                >
                  {!providers.some((p) => p.id === settings.provider) && (
                    <option value={settings.provider}>{settings.provider} (nicht eingerichtet)</option>
                  )}
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} · {fmtNum(p.count)} {p.count === 1 ? 'Modell' : 'Modelle'}
                    </option>
                  ))}
                </select>
              </div>
              <Stacked
                label="Modell"
                help={!model && providerModels.length ? `„${settings.model}“ gibt es bei diesem Anbieter nicht.` : undefined}
              >
                <ModelPicker
                  models={providerModels}
                  value={settings.model}
                  onPick={(m) => void saveSettings({ provider: m.provider, model: m.id })}
                />
              </Stacked>
              <Stacked
                label="Denk-Tiefe"
                help={model && !model.thinking ? 'Dieses Modell unterstützt keine Denk-Tiefe.' : 'Mehr Tiefe heißt gründlicher, aber langsamer und teurer.'}
              >
                <Segmented<AgentThinking>
                  items={THINKING}
                  value={settings.thinking}
                  onChange={(t) => void saveSettings({ thinking: t })}
                  disabled={!model?.thinking}
                  className="w-full [&>button]:flex-1 [&>button]:justify-center"
                />
              </Stacked>
            </>
          )}
        </Group>
      )}
    </>
  );
}

// ─────────────────────────────────── MCP ───────────────────────────────────

function setupSnippets({ name, url }: McpInfo) {
  return [
    { label: 'Claude Code', code: `claude mcp add --transport http --scope user ${name} ${url}` },
    { label: 'Codex', code: `codex mcp add ${name} --url ${url}` },
    // Voll eingerückt, damit keine Zeile in der schmalen Leiste umbricht.
    { label: 'Andere Clients', code: JSON.stringify({ mcpServers: { [name]: { type: 'http', url } } }, null, 2) },
  ];
}

function McpPanel() {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .mcpInfo()
      .then((i) => alive && setInfo(i))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <section className="border-b border-line px-5 py-5">
        <p className="text-sm text-fg-2">
          Andere Agents wie Claude Code oder Codex können über MCP auf deine Crawls zugreifen und selbst Crawls starten. Der
          Zugang ist aktiv, solange Screaming Dog geöffnet ist.
        </p>
        {failed && (
          <p className="mt-3 flex items-start gap-2 text-sm text-fg">
            <Dot tone="err" className="mt-[7px]" />
            Die MCP-Angaben konnten nicht geladen werden.
          </p>
        )}
        {!info && !failed && <p className="mt-3 text-xs text-fg-3">Lade MCP-Angaben …</p>}
      </section>

      {info && (
        <>
          <Group title="Adresse">
            <div className="flex h-8 items-center gap-2 rounded-md border border-line-strong bg-surface-2 pr-1 pl-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg" title={info.url}>
                {info.url}
              </span>
              <CopyButton text={info.url} label="Adresse kopieren" />
            </div>
          </Group>

          <Group title="Einrichten">
            {setupSnippets(info).map((s) => (
              <Stacked key={s.label} label={s.label}>
                <CodeBlock code={s.code} pinnedCopy />
              </Stacked>
            ))}
            <p className="-mt-1 text-xs text-fg-3">
              Den Befehl einmal im Terminal ausführen. Danach steht Screaming Dog in jedem neuen Gespräch des Agents bereit.
            </p>
          </Group>

          <Group title="Werkzeuge">
            <ul className="-my-2 divide-y divide-line">
              {info.tools.map((t) => (
                <li key={t.name} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex min-w-0 items-baseline gap-2">
                      <code className="shrink-0 font-mono text-xs text-fg">{t.name}</code>
                      <span className="truncate text-xs text-fg-2">{t.title}</span>
                    </p>
                    <p className="mt-0.5 text-2xs text-fg-3">{t.summary}</p>
                  </div>
                  {!t.readOnly && <Badge tone="info">steuert Crawls</Badge>}
                </li>
              ))}
            </ul>
          </Group>

          <p className="px-5 py-4 text-2xs text-fg-3">
            Erreichbar nur von diesem Mac. Per MCP gestartete Crawls laufen im Hintergrund und erscheinen unter „Crawls“;
            deine Ansicht wechselt dabei nicht.
          </p>
        </>
      )}
    </>
  );
}

const SUBTITLE: Record<SettingsTab, string> = {
  crawl: 'Gelten ab dem nächsten Crawl.',
  agent: 'Gelten ab der nächsten Nachricht.',
  mcp: 'Für andere Agents auf diesem Mac.',
};

function DrawerBody() {
  const c = useStore((s) => s.config);
  const tab = useStore((s) => s.settingsTab);
  const close = useCallback(() => openSettings(false), []);
  useEscape(close);

  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 animate-sd-fade bg-overlay" onClick={close} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="absolute inset-y-0 right-0 flex w-[420px] max-w-full animate-sd-drawer flex-col border-l border-line bg-surface shadow-pop"
      >
        <header className="shrink-0 border-b border-line px-5 pt-4 pb-3">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id="settings-title" className="text-lg font-semibold text-fg">
                Einstellungen
              </h2>
              <p className="text-xs text-fg-3">{SUBTITLE[tab]}</p>
            </div>
            <IconButton icon={X} label="Schließen" onClick={close} className="-mr-1.5" />
          </div>
          <Segmented<SettingsTab>
            items={[
              { id: 'crawl', label: 'Crawl' },
              { id: 'agent', label: 'Agent' },
              { id: 'mcp', label: 'MCP' },
            ]}
            value={tab}
            onChange={setSettingsTab}
            className="mt-3 w-full [&>button]:flex-1 [&>button]:justify-center"
          />
        </header>

        {tab === 'agent' ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <AgentPanel />
          </div>
        ) : tab === 'mcp' ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <McpPanel />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Group title="Umfang">
              <Field label="Max. URLs" help="Intern und extern zusammen." htmlFor="cfg-max-urls">
                <NumberField
                  id="cfg-max-urls"
                  value={c.maxUrls}
                  min={1}
                  max={MAX_URLS_HARD_LIMIT}
                  onChange={(v) => v !== null && updateConfig({ maxUrls: v })}
                />
              </Field>
              <Field label="Max. Klicktiefe" help="Leer = unbegrenzt." htmlFor="cfg-depth">
                <NumberField
                  id="cfg-depth"
                  value={c.maxDepth}
                  min={0}
                  max={100}
                  nullable
                  placeholder="∞"
                  onChange={(v) => updateConfig({ maxDepth: v })}
                />
              </Field>
              <ToggleField
                label="Subdomains mitcrawlen"
                help="Subdomains der Start-Domain gelten als intern."
                checked={c.crawlSubdomains}
                onChange={(v) => updateConfig({ crawlSubdomains: v })}
              />
              <ToggleField
                label="XML-Sitemaps einbeziehen"
                help="Sitemaps aus robots.txt und /sitemap.xml lesen und deren URLs mitcrawlen."
                checked={c.crawlSitemaps}
                onChange={(v) => updateConfig({ crawlSitemaps: v })}
              />
            </Group>

            <Group title="Geschwindigkeit">
              <Field label="Parallele Anfragen" help="1–20. Mehr ist schneller, belastet den Server aber stärker." htmlFor="cfg-conc">
                <NumberField
                  id="cfg-conc"
                  value={c.concurrency}
                  min={1}
                  max={20}
                  onChange={(v) => v !== null && updateConfig({ concurrency: v })}
                />
              </Field>
              <Field label="Max. URLs pro Sekunde" help="Leer = ungedrosselt." htmlFor="cfg-rate">
                <NumberField
                  id="cfg-rate"
                  value={c.maxUrlsPerSecond}
                  min={1}
                  max={1000}
                  nullable
                  placeholder="∞"
                  onChange={(v) => updateConfig({ maxUrlsPerSecond: v })}
                />
              </Field>
              <Field label="Timeout in Sekunden" help="Danach gilt eine URL als „Keine Antwort“." htmlFor="cfg-timeout">
                <NumberField
                  id="cfg-timeout"
                  value={Math.round(c.timeoutMs / 1000)}
                  min={1}
                  max={120}
                  onChange={(v) => v !== null && updateConfig({ timeoutMs: v * 1000 })}
                />
              </Field>
            </Group>

            <Group title="Verhalten">
              <ToggleField
                label="robots.txt beachten"
                checked={c.respectRobots}
                onChange={(v) => updateConfig({ respectRobots: v })}
              />
              <ToggleField
                label="nofollow-Links folgen"
                help="Interne Links mit rel=nofollow trotzdem crawlen."
                checked={c.followNofollow}
                onChange={(v) => updateConfig({ followNofollow: v })}
              />
              <ToggleField
                label="Externe Links prüfen"
                help="Status externer Ziele abfragen."
                checked={c.checkExternal}
                onChange={(v) => updateConfig({ checkExternal: v })}
              />
              <ToggleField label="Bilder prüfen" checked={c.checkImages} onChange={(v) => updateConfig({ checkImages: v })} />
              <ToggleField
                label="CSS & JavaScript prüfen"
                checked={c.checkResources}
                onChange={(v) => updateConfig({ checkResources: v })}
              />
            </Group>

            <Group title="User-Agent">
              <UserAgentField />
            </Group>

            <Group title="Ein-/Ausschließen">
              <PatternField
                label="Nur URLs crawlen, die passen"
                help="Regex, eine pro Zeile. Leer = alle internen URLs."
                placeholder="/blog/"
                value={c.include}
                onChange={(v) => updateConfig({ include: v })}
              />
              <PatternField
                label="URLs ausschließen"
                help="Regex, eine pro Zeile. Treffer werden komplett ignoriert."
                placeholder={'\\?sort=\n/tag/'}
                value={c.exclude}
                onChange={(v) => updateConfig({ exclude: v })}
              />
            </Group>
          </div>
        )}

        <footer className="flex shrink-0 items-center justify-between border-t border-line px-5 py-3">
          {tab === 'crawl' ? (
            <Button variant="ghost" onClick={resetConfig}>
              Zurücksetzen
            </Button>
          ) : (
            <span />
          )}
          <Button variant="primary" onClick={close}>
            Fertig
          </Button>
        </footer>
      </aside>
    </div>
  );
}

export function SettingsDrawer() {
  const open = useStore((s) => s.settingsOpen);
  return open ? <DrawerBody /> : null;
}
