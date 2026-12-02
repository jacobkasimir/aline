import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import { t } from '../i18n/de';

export type MenuEntry =
  | { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }
  | { separator: true }
  | { heading: string };

/** Context menu with keyboard navigation (arrow keys, Home/End, Escape). */
export function Menu({ items, label = t.common.more, trigger, size = 'normal' }: { items: MenuEntry[]; label?: string; trigger?: ReactNode; size?: 'normal' | 'sm' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = 220;
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    const estH = Math.min(items.length * 38 + 8, window.innerHeight * 0.7);
    const below = r.bottom + 4 + estH < window.innerHeight;
    setPos({ top: below ? r.bottom + 4 : Math.max(8, r.top - estH - 4), left });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
    first?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, pos]);

  const onKey = (e: React.KeyboardEvent) => {
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); els[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); els[els.length - 1]?.focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); }
  };

  return (
    <>
      <button ref={btn} type="button" className={trigger ? 'btn btn-sm' : `icon-btn ${size === 'sm' ? 'icon-btn-sm' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={trigger ? undefined : label} title={trigger ? undefined : label} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
        {trigger ?? <MoreHorizontal size={18} />}
      </button>
      {open && pos && createPortal(
        <div ref={menu} id={id} className="menu" role="menu" aria-label={label} style={{ top: pos.top, left: pos.left }} onKeyDown={onKey}>
          {items.map((it, i) =>
            'separator' in it ? <div key={i} className="menu-sep" role="separator" /> :
            'heading' in it ? <div key={i} className="menu-label">{it.heading}</div> : (
              <button key={i} type="button" role="menuitem" tabIndex={-1} aria-disabled={it.disabled || undefined} className={it.danger ? 'danger' : ''}
                onClick={(e) => { e.stopPropagation(); if (it.disabled) return; setOpen(false); btn.current?.focus(); it.onSelect(); }}>
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
