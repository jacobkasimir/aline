import { useEffect, useState } from 'react';
import type { Task } from '../../db/types';
import { Dialog } from '../../ui/Dialog';
import { MAX_FOCUS } from '../../db/services/settings';
import { isOverdue, sortTasks } from '../../domain/tasks';
import { formatRelativeDay } from '../../domain/dates';
import { t } from '../../i18n/de';

export function FocusPicker({ open, onClose, tasks, selected, excludeId, today, locale, onSave }: { open: boolean; onClose: () => void; tasks: Task[]; selected: string[]; /** Main task of the day: already shown in the hero, so not offered here. */ excludeId?: string; today: string; locale: string; onSave: (ids: string[]) => void }) {
  const [sel, setSel] = useState<string[]>(selected);
  useEffect(() => { if (open) setSel(selected); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const open_ = sortTasks(tasks.filter((x) => x.status === 'open' && x.id !== excludeId), 'due');
  const relevant = open_.filter((x) => x.dueDate && x.dueDate <= today);
  const others = open_.filter((x) => !relevant.includes(x));
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= MAX_FOCUS ? s : [...s, id]));
  const row = (x: Task) => (
    <li key={x.id} className="list-row">
      <label className="check" style={{ flex: 1, minWidth: 0 }}>
        <input type="checkbox" checked={sel.includes(x.id)} disabled={!sel.includes(x.id) && sel.length >= MAX_FOCUS} onChange={() => toggle(x.id)} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.title}</span>
      </label>
      {x.dueDate && <span className={`small ${isOverdue(x, today) ? 'overdue' : 'muted'}`}>{formatRelativeDay(x.dueDate, today, locale)}</span>}
    </li>
  );
  return (
    <Dialog open={open} onClose={onClose} title="Außerdem wichtig wählen" footer={<><span className="small muted" style={{ marginRight: 'auto' }} aria-live="polite">{sel.length} von {MAX_FOCUS} gewählt</span><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" onClick={() => { onSave(sel); onClose(); }}>{t.common.save}</button></>}>
      <p className="small muted">Wähle bis zu drei weitere Aufgaben neben der Aufgabe des Tages. Sie bleiben unverändert in ihren Listen — der Fokus ist nur ein Verweis.</p>
      {open_.length === 0 ? <p className="muted">Keine offenen Aufgaben vorhanden.</p> : (
        <>
          {relevant.length > 0 && <><div className="group-label">Heute & überfällig</div><ul className="list card card-flush">{relevant.map(row)}</ul></>}
          {others.length > 0 && <><div className="group-label">Weitere offene Aufgaben</div><ul className="list card card-flush" style={{ maxHeight: 300, overflowY: 'auto' }}>{others.map(row)}</ul></>}
        </>
      )}
    </Dialog>
  );
}
