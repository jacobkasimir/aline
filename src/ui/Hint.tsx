import { useState, type ReactNode } from 'react';
import { Lightbulb, X } from 'lucide-react';

const key = (id: string) => `aline.hint.${id}`;

function isDismissed(id: string): boolean {
  try {
    return localStorage.getItem(key(id)) === '1';
  } catch {
    return false;
  }
}

/**
 * A one-time tip (gestures, shortcuts). Once dismissed it stays hidden on this device;
 * the same help is in Einstellungen → Hilfe / the shortcuts dialog, so nothing is lost.
 */
export function Hint({ id, children, className = '' }: { id: string; children: ReactNode; className?: string }) {
  const [hidden, setHidden] = useState(() => isDismissed(id));
  if (hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(key(id), '1');
    } catch { /* only a convenience */ }
  };
  return (
    <div className={`hint ${className}`} role="note">
      <Lightbulb size={14} aria-hidden className="hint-icon" />
      <p className="xs">{children}</p>
      <button type="button" className="icon-btn icon-btn-sm" aria-label="Tipp ausblenden" onClick={dismiss}><X size={14} /></button>
    </div>
  );
}
