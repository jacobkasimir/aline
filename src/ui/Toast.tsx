import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n/de';

interface ToastItem {
  id: number;
  message: string;
  kind: 'info' | 'error';
  undo?: () => void | Promise<void>;
  action?: { label: string; run: () => void };
}
type ToastFn = (message: string, opts?: { kind?: 'info' | 'error'; undo?: () => void | Promise<void>; action?: { label: string; run: () => void }; duration?: number }) => void;

const Ctx = createContext<ToastFn>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const remove = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const toast = useCallback<ToastFn>((message, opts = {}) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-2), { id, message, kind: opts.kind ?? 'info', undo: opts.undo, action: opts.action }]);
    window.setTimeout(() => remove(id), opts.duration ?? (opts.undo ? 7000 : opts.kind === 'error' ? 8000 : 3500));
  }, [remove]);
  return (
    <Ctx.Provider value={toast}>
      {children}
      <div className="toasts" role="region" aria-label="Benachrichtigungen">
        <div aria-live="polite" className="stack-sm">
          {items.map((it) => (
            <div key={it.id} className={`toast ${it.kind === 'error' ? 'error' : ''}`} role={it.kind === 'error' ? 'alert' : 'status'}>
              <span className="toast-msg">{it.message}</span>
              {it.undo && (
                <button type="button" onClick={async () => { remove(it.id); await it.undo!(); }}>{t.common.undo}</button>
              )}
              {it.action && (
                <button type="button" onClick={() => { remove(it.id); it.action!.run(); }}>{it.action.label}</button>
              )}
              <button type="button" aria-label={t.common.close} onClick={() => remove(it.id)}>×</button>
            </div>
          ))}
        </div>
      </div>
    </Ctx.Provider>
  );
}
