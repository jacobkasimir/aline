import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bell, Plus, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import { createReminder, deleteReminder } from '../../db/services/reminders';
import type { ReminderSource } from '../../db/types';
import { formatDateKey, type DateKey } from '../../domain/dates';
import { useSettings, useToday } from '../../app/context';
import { RecurrenceEditor, describeRule } from '../../ui/RecurrenceEditor';
import type { RecurrenceRule } from '../../domain/recurrence';
import { scheduledNotificationsAvailable } from '../../app/notifications';

/** Reminder list + add form attached to a task, habit or note. */
export function RemindersInline({ sourceType, sourceId, title, defaultDate }: { sourceType: ReminderSource; sourceId: string; title: string; defaultDate?: DateKey }) {
  const s = useSettings();
  const today = useToday();
  const list = useLiveQuery(() => db.reminders.where('[sourceType+sourceId]').equals([sourceType, sourceId]).toArray(), [sourceType, sourceId]) ?? [];
  const [adding, setAdding] = useState(false);
  const [date, setDate] = useState(defaultDate ?? today);
  const [time, setTime] = useState('09:00');
  const [repeat, setRepeat] = useState<RecurrenceRule | null>(null);
  return (
    <div className="stack-sm">
      <div className="row"><Bell size={16} /><span className="label">Erinnerungen</span><span className="spacer" />{!adding && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdding(true)}><Plus size={14} /> Erinnerung</button>}</div>
      {list.length === 0 && !adding && <p className="small muted">Keine Erinnerungen.</p>}
      <ul className="list stack-sm">
        {list.map((r) => (
          <li key={r.id} className="row small">
            <span className="num">{formatDateKey(r.occurrenceDate, s.locale, { dateStyle: 'medium' })}, {r.time}</span>
            {r.repeat && <span className="badge">{describeRule(r.repeat, s.locale)}</span>}
            {r.status === 'done' && <span className="badge badge-success">Erledigt</span>}
            <span className="spacer" />
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Erinnerung löschen" onClick={() => deleteReminder(r.id)}><Trash2 size={14} /></button>
          </li>
        ))}
      </ul>
      {adding && (
        <div className="card stack-sm" style={{ padding: 12 }}>
          <div className="row-wrap">
            <label className="sr-only" htmlFor={`rem-d-${sourceId}`}>Datum</label>
            <input id={`rem-d-${sourceId}`} type="date" className="input" style={{ width: 'auto' }} value={date} onChange={(e) => setDate(e.target.value)} />
            <label className="sr-only" htmlFor={`rem-t-${sourceId}`}>Uhrzeit</label>
            <input id={`rem-t-${sourceId}`} type="time" className="input" style={{ width: 'auto' }} value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <label className="check"><input type="checkbox" checked={!!repeat} onChange={(e) => setRepeat(e.target.checked ? { freq: 'daily', interval: 1 } : null)} /> Wiederholen</label>
          {repeat && <RecurrenceEditor value={repeat} onChange={setRepeat} locale={s.locale} idPrefix={`rem-${sourceId}`} />}
          <div className="row">
            <button type="button" className="btn btn-sm btn-primary" disabled={!date || !time} onClick={async () => { await createReminder({ title, date, time, sourceType, sourceId, repeat: repeat ?? undefined }); setAdding(false); setRepeat(null); }}>Erinnerung speichern</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdding(false)}>Abbrechen</button>
          </div>
          <p className="xs muted">{scheduledNotificationsAvailable() ? 'Erinnerungen erscheinen in der App und als Systembenachrichtigung, auch bei geschlossener App.' : 'Erinnerungen erscheinen zuverlässig in der App. Systembenachrichtigungen sind nur möglich, solange Aline geöffnet ist.'}</p>
        </div>
      )}
    </div>
  );
}
