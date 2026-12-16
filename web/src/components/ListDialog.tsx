import { useCallback, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { fmtNum, normalizeInputUrl } from '../lib/format.ts';
import { openList, updateConfig, useStore } from '../lib/store.ts';
import { Button, IconButton, useEscape } from './ui.tsx';

function parse(text: string) {
  const valid: string[] = [];
  const seen = new Set<string>();
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const u = normalizeInputUrl(t);
    if (!u) invalid++;
    else if (!seen.has(u)) {
      seen.add(u);
      valid.push(u);
    }
  }
  return { valid, invalid };
}

function DialogBody() {
  const initial = useStore((s) => s.config.listUrls);
  const [text, setText] = useState(() => initial.join('\n'));
  const { valid, invalid } = useMemo(() => parse(text), [text]);
  const close = useCallback(() => openList(false), []);
  useEscape(close);

  const apply = () => {
    if (!valid.length) return;
    updateConfig({ listUrls: valid, mode: 'list' });
    close();
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <div className="absolute inset-0 animate-sd-fade bg-overlay" onClick={close} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="list-title"
        className="relative flex w-[600px] max-w-full animate-sd-pop flex-col rounded-xl border border-line bg-surface shadow-pop"
      >
        <header className="flex items-start gap-3 px-5 pt-4 pb-3">
          <div className="min-w-0 flex-1">
            <h2 id="list-title" className="text-lg font-semibold text-fg">
              URL-Liste
            </h2>
            <p className="text-xs text-fg-3">Eine URL pro Zeile. Geprüft werden genau diese URLs, Links werden nicht weiter verfolgt.</p>
          </div>
          <IconButton icon={X} label="Schließen" onClick={close} className="-mr-1.5" />
        </header>
        <div className="px-5">
          <textarea
            autoFocus
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                apply();
              }
            }}
            placeholder={'https://example.com/\nhttps://example.com/kontakt\nhttps://example.com/impressum'}
            aria-label="URLs, eine pro Zeile"
            className="block h-72 w-full resize-none rounded-md border border-line-strong bg-surface px-3 py-2 text-xs leading-5 text-fg placeholder:text-fg-3"
          />
        </div>
        <footer className="flex items-center gap-3 px-5 py-4">
          <p className="min-w-0 flex-1 text-xs text-fg-2 tnum">
            {fmtNum(valid.length)} {valid.length === 1 ? 'gültige URL' : 'gültige URLs'}
            {invalid > 0 && <span className="text-warn"> · {fmtNum(invalid)} ungültig</span>}
          </p>
          <Button variant="ghost" onClick={close}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={apply} disabled={!valid.length}>
            Übernehmen
          </Button>
        </footer>
      </div>
    </div>
  );
}

export function ListDialog() {
  const open = useStore((s) => s.listOpen);
  return open ? <DialogBody /> : null;
}
