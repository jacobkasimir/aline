import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { Dialog } from '../../ui/Dialog';
import { useNow, useSettings, useToday } from '../../app/context';
import { isOverdue } from '../../domain/tasks';
import { isRelevantOn } from '../../domain/habits';
import { addDays, formatRelativeDay, wallTimeOfInstant } from '../../domain/dates';
import { setTaskStatus, updateTask } from '../../db/services/tasks';
import { dueAt } from '../../domain/reminders';

const STEPS = ['Überfälliges', 'Fokus', 'Gewohnheiten', 'Erinnerungen'];

/** Optional, short daily planning flow. Every step can be skipped. */
export function PlanningFlow({ open, onClose, onPickFocus, onPickMain }: { open: boolean; onClose: () => void; onPickFocus: () => void; onPickMain?: () => void }) {
  const s = useSettings();
  const today = useToday();
  const now = useNow(60_000);
  const [step, setStep] = useState(0);
  const tasks = useLiveQuery(() => db.tasks.where('status').equals('open').toArray(), []) ?? [];
  const habits = useLiveQuery(() => db.habits.toArray(), []) ?? [];
  const reminders = useLiveQuery(() => db.reminders.where('status').equals('active').toArray(), []) ?? [];
  const day = useLiveQuery(() => db.days.get(today), [today]);
  const overdue = tasks.filter((x) => isOverdue(x, today));
  const dueHabits = habits.filter((h) => isRelevantOn(h, today));
  const endOfDay = now + 24 * 3_600_000;
  const todaysReminders = reminders.filter((r) => dueAt(r) <= endOfDay).sort((a, b) => dueAt(a) - dueAt(b));
  const close = () => { setStep(0); onClose(); };
  return (
    <Dialog open={open} onClose={close} title={`Tag planen · ${STEPS[step]}`} footer={<>
      <span className="small muted" style={{ marginRight: 'auto' }}>Schritt {step + 1} von {STEPS.length}</span>
      {step > 0 && <button className="btn" onClick={() => setStep(step - 1)}>Zurück</button>}
      {step < STEPS.length - 1 ? <button className="btn btn-primary" onClick={() => setStep(step + 1)}>Weiter</button> : <button className="btn btn-primary" onClick={close}>Fertig</button>}
    </>}>
      {step === 0 && (overdue.length === 0 ? <p className="muted">Nichts überfällig.</p> : (
        <>
          <p className="small muted">Entscheide bewusst — nichts wird automatisch verschoben.</p>
          <ul className="list card card-flush">
            {overdue.map((x) => (
              <li key={x.id} className="list-row" style={{ flexWrap: 'wrap' }}>
                <div className="row-main"><span className="row-title">{x.title}</span><span className="row-meta overdue">{formatRelativeDay(x.dueDate!, today, s.locale)}</span></div>
                <div className="row">
                  <button className="btn btn-sm" onClick={() => updateTask(x.id, { dueDate: today })}>Heute</button>
                  <button className="btn btn-sm" onClick={() => updateTask(x.id, { dueDate: addDays(today, 1) })}>Morgen</button>
                  <button className="btn btn-sm" onClick={() => setTaskStatus(x.id, true)}>Erledigt</button>
                </div>
              </li>
            ))}
          </ul>
          <p className="xs muted">Was du nicht anfasst, bleibt überfällig.</p>
        </>
      ))}
      {step === 1 && (
        <div className="stack">
          <p className="muted">Du hast {day?.focusTaskIds.filter((id) => id !== day.mainTaskId).length ?? 0} von 3 weiteren Fokus-Aufgaben gewählt.</p>
          <div className="row">
            {onPickMain && <button className="btn" onClick={onPickMain}>Aufgabe des Tages wählen …</button>}
            <button className="btn" onClick={onPickFocus}>Außerdem wichtig wählen …</button>
          </div>
        </div>
      )}
      {step === 2 && (dueHabits.length === 0 ? <p className="muted">Heute sind keine Gewohnheiten geplant.</p> : <ul className="list stack-sm">{dueHabits.map((h) => <li key={h.id}>{h.name}{h.preferredTime ? <span className="muted small"> · {h.preferredTime}</span> : null}</li>)}</ul>)}
      {step === 3 && (todaysReminders.length === 0 ? <p className="muted">Keine Erinnerungen in den nächsten 24 Stunden.</p> : <ul className="list stack-sm">{todaysReminders.map((r) => { const w = wallTimeOfInstant(dueAt(r), r.timeZone); return <li key={r.id} className="row"><span className="num small muted" style={{ width: 120 }}>{formatRelativeDay(w.date, today, s.locale)}, {w.time}</span>{r.title}</li>; })}</ul>)}
    </Dialog>
  );
}
