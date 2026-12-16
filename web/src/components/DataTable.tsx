import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import clsx from 'clsx';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { UrlRecord } from '../../../shared/types.ts';
import type { ColumnDef } from '../lib/columns.tsx';
import type { Ctx } from '../lib/derive.ts';
import { select, setColWidth, toggleSort, useStore, type AreaId } from '../lib/store.ts';
import { isTyping } from './ui.tsx';

const ROW_H = 32;
const HEAD_H = 32;

function startResize(e: ReactPointerEvent, colId: string, startW: number) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  const move = (ev: PointerEvent) => setColWidth(colId, startW + ev.clientX - x0);
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    document.body.style.cursor = '';
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  document.body.style.cursor = 'col-resize';
}

export function DataTable({
  area,
  rows,
  columns,
  ctx,
}: {
  area: AreaId;
  rows: UrlRecord[];
  columns: ColumnDef[];
  ctx: Ctx;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const colWidths = useStore((s) => s.colWidths);
  const sort = useStore((s) => s.sorts[area] ?? null);
  const selectedId = useStore((s) => s.selectedId);

  const widths = columns.map((c) => colWidths[c.id] ?? c.width);
  const total = widths.reduce((a, b) => a + b, 0);

  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    paddingStart: HEAD_H,
    scrollPaddingStart: HEAD_H,
    getItemKey: (i) => rows[i]?.id ?? i,
  });

  // Auswahl von außen (Pfeiltasten, Detailpanel) in Sicht scrollen – nur bei Auswahlwechsel.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    if (selectedId === null) return;
    // Einen Frame warten: direkt nach einem Ansichtswechsel (Sprung aus dem Agent-Chat)
    // ist der Scrollbereich noch nicht vermessen und scrollToIndex liefe ins Leere.
    const raf = requestAnimationFrame(() => {
      const i = rowsRef.current.findIndex((r) => r.id === selectedId);
      if (i >= 0) v.scrollToIndex(i, { align: 'auto' });
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedId]); // bewusst nur bei Auswahlwechsel, nicht bei neuen Zeilen

  // ↑/↓ bewegen die Auswahl
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useStore.getState();
      if (s.settingsOpen || s.listOpen) return;
      const list = rowsRef.current;
      if (!list.length) return;
      e.preventDefault();
      const cur = s.selectedId === null ? -1 : list.findIndex((r) => r.id === s.selectedId);
      const next =
        cur < 0 ? 0 : e.key === 'ArrowDown' ? Math.min(list.length - 1, cur + 1) : Math.max(0, cur - 1);
      select(list[next].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const items = v.getVirtualItems();

  return (
    <div ref={scrollRef} className="absolute inset-0 overflow-auto bg-surface" role="grid" aria-rowcount={rows.length}>
      <div className="relative min-w-full" style={{ width: total, height: v.getTotalSize() }}>
        {/* Kopf */}
        <div
          role="row"
          className="sticky top-0 z-20 flex h-8 w-full border-b border-line bg-surface-2 text-2xs font-medium text-fg-2"
        >
          {columns.map((c, i) => {
            const active = sort?.col === c.id;
            return (
              <div
                key={c.id}
                role="columnheader"
                aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                onClick={() => toggleSort(area, c.id)}
                title="Sortieren"
                className={clsx(
                  'group/h relative flex shrink-0 cursor-pointer items-center gap-1 px-3 select-none hover:text-fg',
                  c.align === 'right' && 'justify-end',
                  i === 0 && 'sticky left-0 z-10 border-r border-line bg-surface-2',
                  active && 'text-fg',
                )}
                style={{ width: widths[i] }}
              >
                <span className="truncate">{c.label}</span>
                {active &&
                  (sort!.dir === 'asc' ? (
                    <ArrowUp size={12} strokeWidth={2} className="shrink-0 text-accent-fg" />
                  ) : (
                    <ArrowDown size={12} strokeWidth={2} className="shrink-0 text-accent-fg" />
                  ))}
                <span
                  aria-hidden
                  onPointerDown={(e) => startResize(e, c.id, widths[i])}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute top-0 right-0 z-10 flex h-full w-2 cursor-col-resize justify-end"
                >
                  <span className="h-full w-px bg-transparent group-hover/h:bg-line-strong" />
                </span>
              </div>
            );
          })}
        </div>

        {/* Zeilen */}
        {items.map((vi) => {
          const r = rows[vi.index];
          if (!r) return null;
          const selected = r.id === selectedId;
          return (
            <div
              key={vi.key}
              role="row"
              aria-selected={selected}
              onClick={() => select(r.id)}
              onDoubleClick={() => window.open(r.url, '_blank', 'noopener,noreferrer')}
              className={clsx(
                'group absolute left-0 flex w-full cursor-default border-b border-line text-xs text-fg',
                selected ? 'bg-accent-soft' : 'hover:bg-surface-2',
              )}
              style={{ top: vi.start, height: ROW_H }}
            >
              {columns.map((c, i) => (
                <div
                  key={c.id}
                  role="gridcell"
                  title={c.tip ? String(c.csv(r, ctx)) : undefined}
                  className={clsx(
                    'flex shrink-0 items-center overflow-hidden px-3 whitespace-nowrap',
                    c.align === 'right' && 'justify-end tnum',
                    i === 0 && 'sticky left-0 z-[1] border-r border-line bg-surface',
                    i === 0 && !selected && 'group-hover:bg-surface-2',
                  )}
                  style={{ width: widths[i] }}
                >
                  {i === 0 && selected && (
                    <>
                      <span aria-hidden className="absolute inset-0 bg-accent-soft" />
                      <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
                    </>
                  )}
                  {i === 0 ? <span className="relative flex min-w-0">{c.render(r, ctx)}</span> : c.render(r, ctx)}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
