import { useState } from 'react';
import clsx from 'clsx';
import { ChevronRight, CircleCheck } from 'lucide-react';
import { useDerived } from '../lib/derive.ts';
import { fmtNum, fmtPct } from '../lib/format.ts';
import { SEVERITY_LABEL, type Severity } from '../lib/registry.ts';
import { goTo } from '../lib/store.ts';
import { Badge, DOT_TONE, Dot, IC, SEV_TONE, SevIcon, Segmented } from './ui.tsx';

type Filter = 'all' | Severity;
const SEVERITIES: Severity[] = ['error', 'warning', 'notice'];

export function IssuesView() {
  const { issues } = useDerived();
  const [filter, setFilter] = useState<Filter>('all');
  const bySev = Object.fromEntries(SEVERITIES.map((s) => [s, issues.filter((i) => i.severity === s).length])) as Record<
    Severity,
    number
  >;
  const shown = filter === 'all' ? issues : issues.filter((i) => i.severity === filter);

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-4 p-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-fg">Issues</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-2">
              {SEVERITIES.map((s) => (
                <span key={s} className="inline-flex items-center gap-1.5">
                  <Dot tone={SEV_TONE[s]} />
                  <span className="tnum">{fmtNum(bySev[s])}</span>
                  {bySev[s] === 1 ? SEVERITY_LABEL[s].one : SEVERITY_LABEL[s].many}
                </span>
              ))}
            </p>
          </div>
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            items={[
              { id: 'all', label: 'Alle' },
              { id: 'error', label: 'Fehler' },
              { id: 'warning', label: 'Warnungen' },
              { id: 'notice', label: 'Hinweise' },
            ]}
          />
        </header>

        {shown.length ? (
          <ul className="overflow-hidden rounded-lg border border-line bg-surface shadow-card">
            {shown.map((i) => {
              const tone = SEV_TONE[i.severity];
              const share = i.base ? Math.min(100, (i.count / i.base) * 100) : 0;
              return (
                <li key={`${i.area.id}:${i.filter.id}`} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    onClick={() => goTo(i.area.id, i.filter.id)}
                    className="flex h-14 w-full items-center gap-4 px-4 text-left transition-colors duration-150 hover:bg-surface-2"
                  >
                    <SevIcon severity={i.severity} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{i.filter.issue ?? i.filter.label}</span>
                      <span className="block truncate text-xs text-fg-2">{i.filter.description}</span>
                    </span>
                    <Badge className="hidden md:inline-flex">{i.area.label}</Badge>
                    <span className="flex w-36 shrink-0 flex-col items-end gap-1">
                      <span className="text-sm">
                        <span className="font-semibold text-fg tnum">{fmtNum(i.count)}</span>
                        <span className="ml-1.5 text-2xs text-fg-3 tnum">{fmtPct(i.count, i.base)}</span>
                      </span>
                      <span className="h-1 w-full overflow-hidden rounded-full bg-surface-3">
                        <span
                          className={clsx('block h-full rounded-full', DOT_TONE[tone])}
                          style={{ width: `${Math.max(share, 2)}%` }}
                        />
                      </span>
                    </span>
                    <ChevronRight {...IC} className="shrink-0 text-fg-3" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-line bg-surface px-6 py-16 text-center shadow-card">
            <span className="inline-flex size-10 items-center justify-center rounded-full bg-ok-soft text-ok">
              <CircleCheck size={20} strokeWidth={1.75} />
            </span>
            <p className="text-sm font-medium text-fg">
              {issues.length ? 'Keine Issues dieser Stufe' : 'Keine Probleme gefunden'}
            </p>
            <p className="text-xs text-fg-3">
              {issues.length ? 'Wähle oben eine andere Stufe.' : 'Für die bisher gecrawlten URLs ist alles im grünen Bereich.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
