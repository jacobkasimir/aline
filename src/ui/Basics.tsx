import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, PencilLine } from 'lucide-react';
import { t } from '../i18n/de';

export function PageHeader({ title, subtitle, actions, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-header">
      <div style={{ minWidth: 0 }}>
        {children}
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon" aria-hidden>{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Callout({ kind = 'neutral', children, icon }: { kind?: 'neutral' | 'info' | 'warn' | 'error' | 'success'; children: ReactNode; icon?: ReactNode }) {
  const ic = icon ?? (kind === 'warn' || kind === 'error' ? <AlertTriangle size={16} /> : kind === 'success' ? <CheckCircle2 size={16} /> : <Info size={16} />);
  return (
    <div className={`callout ${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      {ic}
      <div>{children}</div>
    </div>
  );
}

export function Field({ label, hint, error, children, className, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: (id: string, describedBy?: string) => ReactNode; className?: string; htmlFor?: string }) {
  const genId = useId();
  const id = htmlFor ?? genId;
  const hintId = `${id}-hint`;
  return (
    <div className={`field ${className ?? ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id, hint || error ? hintId : undefined)}
      {error ? <span id={hintId} className="error-text">{error}</span> : hint ? <span id={hintId} className="hint">{hint}</span> : null}
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

/** Tab bar for switching the content below it (arrow keys move between tabs). The panel uses `${id}-panel`. */
export function Tabs<T extends string>({ id, value, onChange, options, label }: { id: string; value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; label: string }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = options.findIndex((o) => o.value === value);
    const last = options.length - 1;
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i <= 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next]!.value);
    const tab = e.currentTarget.children[next] as HTMLElement;
    tab.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} aria-controls={`${id}-panel`} tabIndex={value === o.value ? 0 : -1} onClick={(e) => { onChange(o.value); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}>{o.label}</button>
      ))}
    </div>
  );
}

export function ProgressBar({ value, max, state, label }: { value: number; max: number; state?: 'ok' | 'warn' | 'over' | 'done'; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : value > 0 ? 100 : 0;
  return (
    <div className={`progress ${state && state !== 'ok' ? state : ''}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Progress ring. Visually capped at 100 %; the underlying value is never modified. */
export function Ring({ ratio, size = 34, done, label }: { ratio: number; size?: number; done?: boolean; label?: string }) {
  const r = (size - 5) / 2;
  const c = 2 * Math.PI * r;
  const shown = Math.max(0, Math.min(1, ratio));
  return (
    <svg className="ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-muted)" strokeWidth="4" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={done ? 'var(--success)' : 'var(--accent)'} strokeWidth="4" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - shown)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

export function SaveIndicator({ state }: { state: 'unsaved' | 'saved' | 'error' | 'conflict' }) {
  if (state === 'error' || state === 'conflict') return <span className="save-state error" role="status"><AlertTriangle size={14} /> {state === 'conflict' ? 'Konflikt – nicht gespeichert' : t.common.saveFailed}</span>;
  if (state === 'saved') return <span className="save-state" role="status"><CheckCircle2 size={14} /> {t.common.saved}</span>;
  return <span className="save-state" role="status"><PencilLine size={14} /> {t.common.unsaved}</span>;
}

export function Loading() {
  return <div className="loading" role="status">Lädt …</div>;
}

/** App mark: the symbol from design/icon/aline-icon.svg in the current text colour (light and dark mode). */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="250 300 760 560" aria-hidden style={{ color: 'var(--text)' }}>
      <path fill="currentColor" d="M447 562 C495 495 528 430 555 392 C585 350 650 330 690 382 L975 812 L675 560 C640 506 620 466 588 466 C545 466 492 506 447 562 Z" />
      <path fill="currentColor" d="M276 792 C276 700 330 592 430 580 C515 570 600 588 700 611 C760 640 860 745 940 830 C860 826 720 800 625 760 C570 736 525 694 462 690 C385 686 322 735 302 792 Z" />
    </svg>
  );
}

/** Wraps an amount so privacy display mode can blur it. */
export function Money({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={`money num ${className ?? ''}`} tabIndex={-1}>{children}</span>;
}
