/**
 * Action sheet opened by a long press: the same entries as the row's "…" menu, as large touch
 * targets in a bottom sheet (Dialog renders as a sheet on small screens; focus trap, Escape).
 */
import type { ReactNode } from 'react';
import { Dialog } from '../Dialog';
import type { MenuEntry } from '../Menu';
import { t } from '../../i18n/de';
import '../motion.css';

export function ActionSheet({ open, title, items, onClose }: { open: boolean; title: ReactNode; items: MenuEntry[]; onClose: () => void }) {
  if (!open) return null;
  return (
    <Dialog open onClose={onClose} title={title} className="action-sheet" footer={<button type="button" className="btn" onClick={onClose}>{t.common.cancel}</button>}>
      <div className="action-sheet-list" role="group">
        {items.map((it, i) =>
          'separator' in it ? <div key={i} className="menu-sep" role="separator" /> :
          'heading' in it ? <div key={i} className="menu-label">{it.heading}</div> : (
            <button key={i} type="button" className={`action-sheet-item ${it.danger ? 'danger' : ''}`} disabled={it.disabled}
              onClick={() => { onClose(); it.onSelect(); }}>
              {it.icon}
              {it.label}
            </button>
          ),
        )}
      </div>
    </Dialog>
  );
}
