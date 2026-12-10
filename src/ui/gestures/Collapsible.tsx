/**
 * Collapsible group with a smooth height animation (CSS grid rows 0fr ⇄ 1fr, no measuring).
 * The header is a real button with aria-expanded/aria-controls; collapsed content is inert.
 * The open state is remembered per viewer in localStorage under `storageKey` (best effort).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { prefersReducedMotion } from './motion';
import '../motion.css';

const STORE = 'aline.collapsed';

function readCollapsed(key: string): boolean | undefined {
  try {
    const v = (JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, boolean>)[key];
    return typeof v === 'boolean' ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Stores only what differs from the default, so the stored map stays small. */
function writeCollapsed(key: string, collapsed: boolean, collapsedByDefault: boolean): void {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, boolean>;
    if (collapsed === collapsedByDefault) delete all[key];
    else all[key] = collapsed;
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    /* per-viewer convenience only */
  }
}

type Phase = 'open' | 'closed' | 'opening' | 'closing';

export function Collapsible({ storageKey, title, count, children, defaultOpen = true, className = '', labelClassName = '', headerExtra }: {
  storageKey?: string;
  title: ReactNode;
  count?: number;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  labelClassName?: string;
  headerExtra?: ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>(() => {
    const c = storageKey ? readCollapsed(storageKey) : undefined;
    return (c === undefined ? !defaultOpen : c) ? 'closed' : 'open';
  });
  const bodyId = useId();
  const body = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = phase === 'open' || phase === 'opening';

  useEffect(() => {
    if (body.current) body.current.inert = !open;
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const toggle = () => {
    const next = !open;
    if (storageKey) writeCollapsed(storageKey, !next, !defaultOpen);
    window.clearTimeout(timer.current);
    if (prefersReducedMotion()) {
      setPhase(next ? 'open' : 'closed');
      return;
    }
    setPhase(next ? 'opening' : 'closing');
    timer.current = window.setTimeout(() => setPhase(next ? 'open' : 'closed'), 240);
  };

  return (
    <div className={`collapsible ${className}`} data-phase={phase}>
      <div className={`group-label collapsible-head ${labelClassName}`}>
        <button type="button" className="collapsible-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          <ChevronDown size={14} className="collapsible-chevron" aria-hidden />
          <span>{title}</span>
          {count !== undefined && <span className="collapsible-count">· {count}</span>}
        </button>
        {headerExtra}
      </div>
      <div id={bodyId} ref={body} className="collapsible-body" data-open={open || undefined}>
        <div className="collapsible-inner">{children}</div>
      </div>
    </div>
  );
}
