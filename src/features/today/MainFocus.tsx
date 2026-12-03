import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Compass, Pencil, Search, Target } from 'lucide-react';
import { db } from '../../db/db';
import type { DayEntry, Task } from '../../db/types';
import { setIntention, setMainTask } from '../../db/services/settings';
import { setTaskStatus } from '../../db/services/tasks';
import { formatRelativeDay } from '../../domain/dates';
import { isOverdue } from '../../domain/tasks';
import { haptic } from '../../app/haptics';
import { NONE } from '../../ui/empty';
import { Dialog } from '../../ui/Dialog';
import { t } from '../../i18n/de';
import { PriorityLabel } from '../tasks/TaskRow';
import { pickerGroups, resolveHero } from './mainTask';
import './today.css';

interface Props {
  day: DayEntry | undefined;
  today: string;
  locale: string;
  nowTime: string;
  onOpenTask: (id: string) => void;
  /** Controlled picker, so other parts of the page (planning flow) can open it. */
  picking: boolean;
  onPickingChange: (v: boolean) => void;
}

/** "Heute im Fokus": the ONE thing for today, either free text or a chosen task. */
export function MainFocus({ day, today, locale, nowTime, onOpenTask, picking, onPickingChange }: Props) {
  const mainId = day?.mainTaskId;
  // `undefined` = loading, `null` = does not exist (anymore).
  const task = useLiveQuery(async () => (mainId ? ((await db.tasks.get(mainId)) ?? null) : null), [mainId]);
  const hero = resolveHero(day, mainId ? task : null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const changeBtn = useRef<HTMLButtonElement>(null);

  const startEdit = () => { setDraft(hero.kind === 'intention' ? hero.text : ''); setEditing(true); };
  useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);
  const stopEdit = (focusBack = true) => { setEditing(false); if (focusBack) requestAnimationFrame(() => changeBtn.current?.focus()); };
  const save = async () => {
    const text = draft.trim();
    if (text) await setIntention(today, text);
    stopEdit();
  };

  const headingId = 'hero-title';
  const done = hero.kind === 'task' && hero.task.status === 'done';

  let body: React.ReactNode;
  if (editing) {
    body = (
      <form className="hero-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label htmlFor="hero-intention" className="sr-only">Absicht für heute</label>
        <textarea id="hero-intention" ref={inputRef} className="hero-input" rows={2} maxLength={200} value={draft} placeholder="Was ist heute das Wichtigste?"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(); }
            if (e.key === 'Escape') { e.stopPropagation(); stopEdit(); }
          }} />
        <div className="hero-actions">
          <button type="submit" className="btn btn-primary btn-sm" disabled={!draft.trim()}>Speichern</button>
          <button type="button" className="btn btn-sm" onClick={() => stopEdit()}>{t.common.cancel}</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setEditing(false); onPickingChange(true); }}>Stattdessen Aufgabe auswählen</button>
          <span className="xs muted hero-count" aria-hidden>{draft.length}/200</span>
        </div>
      </form>
    );
  } else if (hero.kind === 'loading') {
    body = <p className="hero-hint" aria-busy="true">Lädt …</p>;
  } else if (hero.kind === 'empty') {
    body = (
      <>
        <p className="hero-lead">Was ist heute das Wichtigste? Schreibe eine Absicht oder wähle eine Aufgabe, auf die du dich konzentrierst.</p>
        <div className="hero-actions">
          <button type="button" className="btn btn-primary" onClick={startEdit}><Pencil size={16} aria-hidden /> Absicht schreiben</button>
          <button type="button" className="btn" onClick={() => onPickingChange(true)}><Target size={16} aria-hidden /> Aufgabe auswählen</button>
        </div>
      </>
    );
  } else if (hero.kind === 'missing') {
    body = (
      <>
        <p className="hero-hint">Die gewählte Aufgabe existiert nicht mehr. Wähle eine neue oder schreibe eine Absicht.</p>
        <div className="hero-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onPickingChange(true)}>Aufgabe auswählen</button>
          <button type="button" className="btn btn-sm" onClick={startEdit}>Absicht schreiben</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void setMainTask(today, null)}>Entfernen</button>
        </div>
      </>
    );
  } else if (hero.kind === 'intention') {
    body = (
      <>
        <p className="hero-text">{hero.text}</p>
        <div className="hero-actions">
          <button ref={changeBtn} type="button" className="btn btn-sm" onClick={startEdit}>Ändern</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onPickingChange(true)}>Aufgabe auswählen</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void setIntention(today, '')}>Entfernen</button>
        </div>
      </>
    );
  } else {
    const x: Task = hero.task;
    const overdue = isOverdue(x, today, nowTime);
    body = (
      <>
        <div className="hero-task">
          <input type="checkbox" className={`checkbox-round hero-check prio-${x.priority}`} checked={done} aria-label={`${x.title} ${done ? 'wieder öffnen' : 'erledigen'}`}
            onChange={(e) => { if (e.target.checked) haptic('success'); void setTaskStatus(x.id, e.target.checked); }} />
          <div className="hero-task-main">
            <p className="hero-text">{x.title}</p>
            <p className="hero-meta">
              <PriorityLabel p={x.priority} />
              {x.dueDate && <span className={overdue && !done ? 'overdue' : ''}>{formatRelativeDay(x.dueDate, today, locale)}{x.dueTime ? `, ${x.dueTime}` : ''}{overdue && !done ? ' · überfällig' : ''}</span>}
              {!x.dueDate && x.priority === 'medium' && <span>Ohne Datum</span>}
            </p>
          </div>
        </div>
        <div className="hero-actions">
          <button type="button" className="btn btn-sm" onClick={() => onOpenTask(x.id)}>Öffnen</button>
          <button ref={changeBtn} type="button" className="btn btn-sm" onClick={() => onPickingChange(true)}>Ändern</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void setMainTask(today, null)}>Entfernen</button>
        </div>
      </>
    );
  }

  return (
    <section className={`card hero ${done ? 'hero-done' : ''}`} aria-labelledby={headingId}>
      <div className="hero-head">
        <h2 id={headingId} className="hero-label"><Compass size={16} aria-hidden /> Heute im Fokus</h2>
        {done && <span className="hero-badge" role="status"><Check size={14} aria-hidden /> Erledigt ✓</span>}
      </div>
      {body}
      <MainTaskPicker open={picking} onClose={() => onPickingChange(false)} today={today} locale={locale} currentId={mainId}
        onPick={(id) => { void setMainTask(today, id); onPickingChange(false); }}
        onWrite={() => { onPickingChange(false); startEdit(); }} />
    </section>
  );
}

function MainTaskPicker({ open, onClose, today, locale, currentId, onPick, onWrite }: { open: boolean; onClose: () => void; today: string; locale: string; currentId?: string; onPick: (id: string) => void; onWrite: () => void }) {
  const [query, setQuery] = useState('');
  useEffect(() => { if (open) setQuery(''); }, [open]);
  const tasks = useLiveQuery(() => (open ? db.tasks.where('status').equals('open').toArray() : []), [open]) ?? NONE;
  const groups = pickerGroups(tasks, today, query);
  const total = groups.reduce((n, g) => n + g.tasks.length, 0);
  return (
    <Dialog open={open} onClose={onClose} title="Aufgabe des Tages wählen" initialFocus="#hero-search"
      footer={<><button className="btn btn-ghost" style={{ marginRight: 'auto' }} onClick={onWrite}>Stattdessen Absicht schreiben</button><button className="btn" onClick={onClose}>{t.common.cancel}</button></>}>
      <p className="small muted">Die Aufgabe bleibt unverändert in ihrer Liste. „Heute im Fokus“ ist nur ein Verweis.</p>
      <div className="picker-search">
        <Search size={16} aria-hidden />
        <label htmlFor="hero-search" className="sr-only">Aufgaben durchsuchen</label>
        <input id="hero-search" type="search" className="input-bare" placeholder="Aufgaben durchsuchen …" value={query} autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && groups[0]?.tasks[0]) { e.preventDefault(); onPick(groups[0].tasks[0].id); } }} />
      </div>
      <p className="sr-only" aria-live="polite">{total} {total === 1 ? 'Aufgabe' : 'Aufgaben'} gefunden</p>
      {total === 0 ? <p className="muted">{query ? 'Keine passende offene Aufgabe gefunden.' : 'Keine offenen Aufgaben vorhanden.'}</p> : groups.map((g) => (
        <div key={g.key}>
          <div className="group-label">{g.label}</div>
          <ul className="list card card-flush picker-list">
            {g.tasks.map((x) => {
              const overdue = isOverdue(x, today);
              return (
                <li key={x.id}>
                  <button type="button" className="picker-row" aria-current={x.id === currentId ? 'true' : undefined} onClick={() => onPick(x.id)}>
                    <span className="picker-title">{x.title}</span>
                    <span className="picker-meta"><PriorityLabel p={x.priority} />{x.dueDate && <span className={overdue ? 'overdue' : ''}>{formatRelativeDay(x.dueDate, today, locale)}</span>}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </Dialog>
  );
}
