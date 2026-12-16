import type { ReactNode } from 'react';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { Bot, LayoutDashboard, ListChecks } from 'lucide-react';
import { anyChatRunning, useAgent } from '../lib/agent.ts';
import { useDerived } from '../lib/derive.ts';
import { fmtNum } from '../lib/format.ts';
import { AREAS, GROUPS } from '../lib/registry.ts';
import { setView, useStore, type ViewId } from '../lib/store.ts';
import { Badge, Dot, IC, SEV_TONE } from './ui.tsx';

function NavItem({
  id,
  icon: Icon,
  label,
  right,
}: {
  id: ViewId;
  icon: LucideIcon;
  label: string;
  right?: ReactNode;
}) {
  const active = useStore((s) => s.view === id);
  return (
    <button
      type="button"
      onClick={() => setView(id)}
      aria-current={active ? 'page' : undefined}
      className={clsx(
        'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors duration-150',
        active ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-2 hover:bg-surface-3 hover:text-fg',
      )}
    >
      <Icon {...IC} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {right}
    </button>
  );
}

export function Sidebar() {
  const d = useDerived();
  const errorKinds = d.issues.filter((i) => i.severity === 'error').length;
  const agentRunning = useAgent(anyChatRunning);

  return (
    <nav aria-label="Bereiche" className="flex w-[232px] shrink-0 flex-col overflow-y-auto border-r border-line bg-bg p-2">
      <div className="flex flex-col gap-px">
        <NavItem id="overview" icon={LayoutDashboard} label="Übersicht" />
        <NavItem
          id="agent"
          icon={Bot}
          label="Agent"
          right={agentRunning ? <Dot tone="accent" className="animate-pulse" /> : undefined}
        />
        <NavItem
          id="issues"
          icon={ListChecks}
          label="Issues"
          right={
            errorKinds > 0 ? (
              <Badge tone="err" className="tnum">
                {fmtNum(d.issues.length)}
              </Badge>
            ) : (
              <span className="text-2xs text-fg-3 tnum">{fmtNum(d.issues.length)}</span>
            )
          }
        />
      </div>
      {GROUPS.map((g) => (
        <div key={g.id} className="mt-4">
          <h3 className="mb-1 px-2.5 text-2xs font-medium tracking-wider text-fg-3 uppercase">{g.label}</h3>
          <div className="flex flex-col gap-px">
            {AREAS.filter((a) => a.group === g.id).map((a) => {
              const sev = d.areaSeverity[a.id];
              return (
                <NavItem
                  key={a.id}
                  id={a.id}
                  icon={a.icon}
                  label={a.label}
                  right={
                    <span className="flex shrink-0 items-center gap-1.5">
                      {sev && <Dot tone={SEV_TONE[sev]} />}
                      <span className="text-2xs text-fg-3 tnum">{fmtNum(d.base[a.id] ?? 0)}</span>
                    </span>
                  }
                />
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
