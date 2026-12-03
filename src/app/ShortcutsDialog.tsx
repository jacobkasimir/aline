import { Fragment } from 'react';
import { Dialog } from '../ui/Dialog';
import { shortcutGroups } from './shortcuts';
import { t } from '../i18n/de';

/** Overview of all keyboard shortcuts (opened with `?`). */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const groups = shortcutGroups();
  return (
    <Dialog open={open} onClose={onClose} title="Tastenkürzel" size="wide" footer={<button type="button" className="btn btn-primary" onClick={onClose}>{t.common.done}</button>}>
      <div className="shortcut-groups">
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="shortcut-group-title">{g.title}</h3>
            <dl className="shortcut-list">
              {g.items.map((it) => (
                <div key={it.label + it.keys.flat().join('')} className="shortcut-row">
                  <dt>{it.label}</dt>
                  <dd>
                    {it.keys.map((chord, i) => (
                      <Fragment key={i}>
                        {i > 0 && <span className="shortcut-then">dann</span>}
                        {chord.map((k) => <kbd key={k}>{k}</kbd>)}
                      </Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="xs muted">Kürzel aus einem Buchstaben wirken nicht, während du in ein Feld oder eine Notiz schreibst.</p>
    </Dialog>
  );
}
