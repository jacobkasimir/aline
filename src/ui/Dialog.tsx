import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { t } from '../i18n/de';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  /** Controls between the title and the close button. */
  actions?: ReactNode;
  footer?: ReactNode;
  size?: 'normal' | 'wide';
  /** On small screens: full-screen form instead of bottom sheet. */
  fullOnMobile?: boolean;
  className?: string;
  /** Element to focus initially (selector inside dialog). */
  initialFocus?: string;
  hideTitle?: boolean;
  /** Content that handles Escape itself right now (e.g. open suggestions): return true to stay open. */
  keepOnEscape?: (target: HTMLElement) => boolean;
}

/** Accessible modal dialog: focus trap, Escape to close, focus restoration, scroll lock. */
export function Dialog({ open, onClose, title, children, actions, footer, size = 'normal', fullOnMobile, className, initialFocus, hideTitle, keepOnEscape }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const keepOnEscapeRef = useRef(keepOnEscape);
  keepOnEscapeRef.current = keepOnEscape;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const target = (initialFocus && node?.querySelector<HTMLElement>(initialFocus)) || node?.querySelector<HTMLElement>('[data-autofocus]') || node;
    requestAnimationFrame(() => target?.focus());
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (!node) return;
      // Only the topmost dialog handles keys.
      const dialogs = document.querySelectorAll('[data-dialog]');
      if (dialogs[dialogs.length - 1] !== node) return;
      // A menu opened from this dialog lies above it and handles its own keys.
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('[role="menu"]')) return;
      if (e.key === 'Escape') {
        if (target && keepOnEscapeRef.current?.(target)) return;
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab') {
        const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, initialFocus]);

  if (!open) return null;
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} data-dialog role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={`dialog ${size === 'wide' ? 'dialog-wide' : ''} ${fullOnMobile ? 'dialog-full' : ''} ${className ?? ''}`}>
        <div className="dialog-head" style={hideTitle ? { position: 'absolute', opacity: 0, pointerEvents: 'none' } : undefined}>
          <h2 id={titleId}>{title}</h2>
          {actions && <div className="dialog-actions">{actions}</div>}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t.common.close}>
            <X size={18} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Promise-based confirm dialog
// ---------------------------------------------------------------------------

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  /** User must type this text to enable confirmation (strong confirmation). */
  requireText?: string;
}

type ConfirmFn = (o: ConfirmOptions) => Promise<boolean>;
const ConfirmCtx = createContext<ConfirmFn>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const [typed, setTyped] = useState('');
  const confirm = useCallback<ConfirmFn>((o) => new Promise((resolve) => { setTyped(''); setState({ ...o, resolve }); }), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  const blocked = !!state?.requireText && typed.trim() !== state.requireText;
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Dialog
        open={!!state}
        onClose={() => close(false)}
        title={state?.title ?? ''}
        initialFocus={state?.requireText ? 'input' : '[data-confirm-cancel]'}
        footer={
          <>
            <button type="button" className="btn" data-confirm-cancel onClick={() => close(false)}>{t.common.cancel}</button>
            <button type="button" className={`btn ${state?.danger ? 'btn-danger-solid' : 'btn-primary'}`} disabled={blocked} onClick={() => close(true)}>
              {state?.confirmLabel ?? t.common.confirm}
            </button>
          </>
        }
      >
        {typeof state?.body === 'string' ? <p className="muted">{state.body}</p> : state?.body}
        {state?.requireText && (
          <div className="field">
            <label htmlFor="confirm-text">Zur Bestätigung „{state.requireText}“ eingeben</label>
            <input id="confirm-text" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
        )}
      </Dialog>
    </ConfirmCtx.Provider>
  );
}
