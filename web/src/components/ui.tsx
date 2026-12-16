import { useEffect, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import type { LucideIcon } from 'lucide-react';
import { CircleX, Dog, Info, TriangleAlert, X } from 'lucide-react';
import clsx from 'clsx';
import type { Severity } from '../lib/registry.ts';
import { dismissToast, useStore } from '../lib/store.ts';

export const IC = { size: 16, strokeWidth: 1.75 } as const;

export type Tone = 'ok' | 'info' | 'warn' | 'err' | 'crit' | 'mute' | 'accent';

export const BADGE_TONE: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  info: 'bg-info-soft text-info',
  warn: 'bg-warn-soft text-warn',
  err: 'bg-err-soft text-err',
  crit: 'bg-crit-soft text-crit',
  mute: 'bg-mute-soft text-mute',
  accent: 'bg-accent-soft text-accent-fg',
};
export const DOT_TONE: Record<Tone, string> = {
  ok: 'bg-ok-solid',
  info: 'bg-info-solid',
  warn: 'bg-warn-solid',
  err: 'bg-err-solid',
  crit: 'bg-crit-solid',
  mute: 'bg-mute-solid',
  accent: 'bg-accent',
};
export const TEXT_TONE: Record<Tone, string> = {
  ok: 'text-ok',
  info: 'text-info',
  warn: 'text-warn',
  err: 'text-err',
  crit: 'text-crit',
  mute: 'text-mute',
  accent: 'text-accent-fg',
};
export const SOFT_TONE: Record<Tone, string> = {
  ok: 'bg-ok-soft',
  info: 'bg-info-soft',
  warn: 'bg-warn-soft',
  err: 'bg-err-soft',
  crit: 'bg-crit-soft',
  mute: 'bg-mute-soft',
  accent: 'bg-accent-soft',
};

export const SEV_TONE: Record<Severity, Tone> = { error: 'err', warning: 'warn', notice: 'info' };
export const SEV_ICON: Record<Severity, LucideIcon> = { error: CircleX, warning: TriangleAlert, notice: Info };

// ─────────────────────────────────── Buttons ───────────────────────────────────

type Variant = 'primary' | 'secondary' | 'ghost';
const VARIANT: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'bg-surface border border-line-strong text-fg hover:bg-surface-2',
  ghost: 'text-fg-2 hover:bg-surface-3 hover:text-fg',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  icon?: LucideIcon;
}

export function Button({ variant = 'secondary', icon: Icon, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={clsx(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none',
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {Icon && <Icon {...IC} />}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
}

export function IconButton({ icon: Icon, label, className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={clsx(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-2 transition-colors duration-150 hover:bg-surface-3 hover:text-fg disabled:opacity-50',
        className,
      )}
      {...rest}
    >
      <Icon {...IC} />
    </button>
  );
}

// ─────────────────────────────────── Badges ────────────────────────────────────

export function Badge({ tone = 'mute', className, children, title }: { tone?: Tone; className?: string; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={clsx(
        'inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap',
        BADGE_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function statusTone(status: number | null): Tone {
  if (status === null || status === 0) return 'mute';
  if (status < 300) return 'ok';
  if (status < 400) return 'info';
  if (status < 500) return 'err';
  return 'crit';
}

export function StatusBadge({ status, blocked }: { status: number | null; blocked?: boolean }) {
  return (
    <Badge tone={statusTone(status)} className="font-mono font-semibold">
      {status ? status : blocked ? 'Blockiert' : '–'}
    </Badge>
  );
}

export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span className={clsx('inline-block size-1.5 shrink-0 rounded-full', DOT_TONE[tone], className)} />;
}

export function SevIcon({ severity, className }: { severity: Severity; className?: string }) {
  const Icon = SEV_ICON[severity];
  return <Icon {...IC} className={clsx('shrink-0', TEXT_TONE[SEV_TONE[severity]], className)} />;
}

export const Empty = () => <span className="text-fg-3">–</span>;

// ─────────────────────────────────── Eingaben ──────────────────────────────────

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors duration-150',
        checked ? 'bg-accent' : 'bg-fg-3',
      )}
    >
      <span
        className={clsx(
          'inline-block size-3.5 rounded-full bg-surface transition-transform duration-150',
          checked ? 'translate-x-4' : 'translate-x-0.5',
        )}
      />
    </button>
  );
}

export function Segmented<T extends string>({
  items,
  value,
  onChange,
  disabled,
  className,
}: {
  items: { id: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      className={clsx('inline-flex h-8 shrink-0 items-center rounded-md bg-surface-3 p-0.5', disabled && 'opacity-50', className)}
    >
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="radio"
          aria-checked={value === it.id}
          disabled={disabled}
          onClick={() => onChange(it.id)}
          className={clsx(
            'inline-flex h-full items-center gap-1.5 rounded-[4px] px-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-150',
            value === it.id ? 'bg-surface text-fg ring-1 ring-line' : 'text-fg-2 hover:text-fg',
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export const inputCls =
  'h-8 rounded-md border border-line-strong bg-surface px-2.5 text-sm text-fg placeholder:text-fg-3 disabled:opacity-50';

// ─────────────────────────────────── Diverses ──────────────────────────────────

export function Logo({ size = 28, wordmark = true }: { size?: number; wordmark?: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-2 select-none">
      <span
        className={clsx('inline-flex items-center justify-center bg-accent text-on-accent', size > 32 ? 'rounded-lg' : 'rounded-md')}
        style={{ width: size, height: size }}
      >
        <Dog size={Math.round(size * 0.62)} strokeWidth={size > 32 ? 1.75 : 2} className="text-on-accent" />
      </span>
      {wordmark && (
        <span className="text-base font-semibold tracking-tight">
          <span className="text-fg">Screaming</span>
          <span className="text-accent-fg">Dog</span>
        </span>
      )}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="mb-1 inline-flex size-10 items-center justify-center rounded-lg bg-surface-3 text-fg-3">
        <Icon size={20} strokeWidth={1.75} />
      </span>
      <p className="text-sm font-medium text-fg">{title}</p>
      {text && <p className="max-w-sm text-xs text-fg-3">{text}</p>}
    </div>
  );
}

export function useEscape(onEscape: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onEscape, active]);
}

export function useClickOutside(ref: RefObject<HTMLElement | null>, onOutside: () => void, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ref, onOutside, active]);
}

/** Tippt der Nutzer gerade in ein Eingabefeld? */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  if (!toasts.length) return null;
  return (
    <div className="pointer-events-none fixed right-4 bottom-10 z-50 flex w-[360px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="alert"
          className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-line bg-surface py-2.5 pr-2 pl-3 text-sm shadow-pop"
        >
          <CircleX {...IC} className="mt-0.5 shrink-0 text-err" />
          <p className="min-w-0 flex-1 break-words text-fg">{t.text}</p>
          <button
            type="button"
            aria-label="Schließen"
            title="Schließen"
            onClick={() => dismissToast(t.id)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-3 hover:bg-surface-3 hover:text-fg"
          >
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </div>
  );
}
