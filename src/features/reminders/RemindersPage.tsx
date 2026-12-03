import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bell, BellOff, CalendarPlus, Check, Clock, Plus, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import type { Reminder } from '../../db/types';
import { createReminder, deleteReminder, dismissReminder, rescheduleReminder, snoozeReminder, snoozeReminderUntil } from '../../db/services/reminders';
import { updateSettings } from '../../db/services/settings';
import { dueAt, remindersToIcs, tomorrowAt } from '../../domain/reminders';
import { formatDateKey, wallTimeOfInstant } from '../../domain/dates';
import { useNow, useSettings, useToday } from '../../app/context';
import { Callout, EmptyState, PageHeader } from '../../ui/Basics';
import { Dialog } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { useToast } from '../../ui/Toast';
import { RecurrenceEditor, describeRule } from '../../ui/RecurrenceEditor';
import { notificationSupport, requestNotificationPermission, scheduledNotificationsAvailable } from '../../app/notifications';
import { downloadFile } from '../settings/storage';
import { t } from '../../i18n/de';
import type { RecurrenceRule } from '../../domain/recurrence';

export function sourcePath(r: Reminder): string | null {
  if (!r.sourceId) return null;
  return r.sourceType === 'task' ? `/tasks?task=${r.sourceId}` : r.sourceType === 'habit' ? `/habits/${r.sourceId}` : r.sourceType === 'note' ? `/notes/${r.sourceId}` : null;
}

export function ReminderItem({ r, now, locale }: { r: Reminder; now: number; locale: string }) {
  const toast = useToast();
  const [resched, setResched] = useState(false);
  const due = dueAt(r);
  const isDue = r.status === 'active' && due <= now;
  const wt = wallTimeOfInstant(due, r.timeZone);
  const path = sourcePath(r);
  return (
    <li className="list-row">
      <span className="habit-icon" style={isDue ? { background: 'var(--accent-surface)', color: 'var(--accent-text)' } : undefined} aria-hidden>{r.status === 'done' ? <Check size={16} /> : <Bell size={16} />}</span>
      <div className="row-main">
        <span className="row-title">{r.title}</span>
        <span className="row-meta">
          <span className={isDue ? 'overdue' : ''}>{formatDateKey(wt.date, locale, { weekday: 'short', day: 'numeric', month: 'short' })}, {wt.time}{r.snoozedUntil ? ' (verschoben)' : ''}{isDue ? ' · fällig' : ''}</span>
          {r.repeat && <span>{describeRule(r.repeat, locale)}</span>}
          {r.sourceType !== 'standalone' && <span>{t.refType[r.sourceType as 'task']}{path ? <> · <Link to={path}>öffnen</Link></> : null}</span>}
        </span>
      </div>
      {r.status === 'active' && (
        <>
          {isDue && <button type="button" className="btn btn-sm" onClick={() => dismissReminder(r.id)}><Check size={14} /> {r.repeat ? 'Erledigt' : 'Erledigt'}</button>}
          <Menu size="sm" label={`Aktionen für ${r.title}`} items={[
            { heading: 'Später erinnern' },
            { label: 'In 10 Minuten', onSelect: () => snoozeReminder(r.id, 10) },
            { label: 'In 1 Stunde', onSelect: () => snoozeReminder(r.id, 60) },
            { label: 'Morgen um 9:00', onSelect: () => snoozeReminderUntil(r.id, tomorrowAt(wallTimeOfInstant(now, r.timeZone).date, '09:00', r.timeZone)) },
            { separator: true },
            { label: 'Neu planen …', onSelect: () => setResched(true) },
            { label: r.repeat ? 'Diesen Termin abschließen' : 'Erledigt / verwerfen', onSelect: () => dismissReminder(r.id) },
            { label: t.common.delete, danger: true, onSelect: async () => { const old = await deleteReminder(r.id); if (old) toast('Erinnerung gelöscht', { undo: () => db.reminders.put(old).then(() => undefined) }); } },
          ]} />
        </>
      )}
      {r.status === 'done' && <button type="button" className="icon-btn icon-btn-sm" aria-label="Löschen" onClick={() => deleteReminder(r.id)}><Trash2 size={14} /></button>}
      {resched && <RescheduleDialog r={r} onClose={() => setResched(false)} />}
    </li>
  );
}

function RescheduleDialog({ r, onClose }: { r: Reminder; onClose: () => void }) {
  const [date, setDate] = useState(r.occurrenceDate);
  const [time, setTime] = useState(r.time);
  return (
    <Dialog open onClose={onClose} title="Erinnerung neu planen" footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" onClick={async () => { await rescheduleReminder(r.id, date, time); onClose(); }}>{t.common.save}</button></>}>
      <div className="form-grid">
        <div className="field"><label htmlFor="rs-d">{t.common.date}</label><input id="rs-d" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label htmlFor="rs-t">{t.common.time}</label><input id="rs-t" type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></div>
      </div>
    </Dialog>
  );
}

export default function RemindersPage() {
  const s = useSettings();
  const native = scheduledNotificationsAvailable();
  const today = useToday();
  const now = useNow(15_000);
  const toast = useToast();
  const [params] = useSearchParams();
  const all = useLiveQuery(() => db.reminders.toArray(), []);
  const [creating, setCreating] = useState(false);
  const [support, setSupport] = useState(notificationSupport());
  const active = (all ?? []).filter((r) => r.status === 'active').sort((a, b) => dueAt(a) - dueAt(b));
  const due = active.filter((r) => dueAt(r) <= now);
  const upcoming = active.filter((r) => dueAt(r) > now);
  const done = (all ?? []).filter((r) => r.status === 'done').sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
  const highlight = params.get('r');

  const enable = async () => {
    const res = await requestNotificationPermission();
    setSupport(res);
    if (res === 'granted') {
      await updateSettings({ notificationsEnabled: true });
      toast(native ? 'Benachrichtigungen aktiviert' : 'Benachrichtigungen aktiviert (solange Aline geöffnet ist)');
    } else if (res === 'denied') toast(native ? 'Benachrichtigungen wurden blockiert. Du kannst sie in den Systemeinstellungen für Aline erlauben.' : 'Benachrichtigungen wurden im Browser blockiert.', { kind: 'error' });
  };

  return (
    <div className="page page-narrow">
      <PageHeader title={t.nav.reminders} actions={<>
        <button className="btn" disabled={!active.length} onClick={() => { downloadFile('aline-erinnerungen.ics', remindersToIcs(active), 'text/calendar'); toast('Kalenderdatei erstellt – importiere sie in deinen Kalender für zuverlässige Alarme.'); }}><CalendarPlus size={16} /> Als .ics exportieren</button>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Erinnerung</button>
      </>} />
      <div className="stack-lg">
        <Callout kind="info">
          <strong>So funktionieren Erinnerungen in Aline:</strong> Fällige Erinnerungen erscheinen zuverlässig hier und auf der Startseite — auch verpasste, sobald du die App wieder öffnest.{' '}
          {native
            ? <>In der installierten App plant Aline Benachrichtigungen beim System ein — sie kommen <em>auch, wenn Aline geschlossen ist</em> (bis zu 64 kommende Termine bzw. 35 Tage im Voraus; öffne die App gelegentlich, damit weitere eingeplant werden).</>
            : <>Im Browser sind Systembenachrichtigungen nur möglich, <em>solange Aline geöffnet ist</em>; ein geschlossener Browser kann keine lokalen Benachrichtigungen planen.</>}{' '}
          Verlass dich bei Medikamenten oder anderen zeitkritischen Dingen nicht allein auf Aline — der .ics-Export überträgt Termine in deinen Kalender.
        </Callout>
        <div className="card row-wrap" style={{ justifyContent: 'space-between' }}>
          <div className="row">{s.notificationsEnabled && support === 'granted' ? <Bell size={18} color="var(--success)" /> : <BellOff size={18} color="var(--text-secondary)" />}
            <span className="small">{support === 'unsupported' ? 'Dieser Browser unterstützt keine Benachrichtigungen. Erinnerungen erscheinen nur in der App.' : support === 'denied' ? (native ? 'Benachrichtigungen sind blockiert. Erlaube sie in den Systemeinstellungen für Aline.' : 'Benachrichtigungen sind im Browser blockiert. Du kannst sie in den Website-Einstellungen des Browsers erlauben.') : s.notificationsEnabled && support === 'granted' ? (native ? 'Benachrichtigungen sind aktiv und kommen auch bei geschlossener App.' : 'Systembenachrichtigungen sind aktiv, solange Aline geöffnet ist.') : 'Systembenachrichtigungen sind aus.'}</span>
          </div>
          {support !== 'unsupported' && support !== 'denied' && (s.notificationsEnabled && support === 'granted'
            ? <button className="btn btn-sm" onClick={() => updateSettings({ notificationsEnabled: false })}>Deaktivieren</button>
            : <button className="btn btn-sm" onClick={enable}>Aktivieren</button>)}
        </div>
        {all === undefined ? null : active.length === 0 && done.length === 0 ? (
          <div className="card"><EmptyState icon={<Clock size={20} />} title="Keine Erinnerungen" action={<button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> Erinnerung anlegen</button>}>Erinnerungen können für sich stehen oder an Aufgaben, Gewohnheiten und Notizen hängen.</EmptyState></div>
        ) : (
          <>
            {due.length > 0 && <section aria-labelledby="r-due"><h2 id="r-due" className="group-label overdue">Fällig · {due.length}</h2><ul className="list card card-flush">{due.map((r) => <div key={r.id} style={highlight === r.id ? { outline: '2px solid var(--accent)', borderRadius: 8 } : undefined}><ReminderItem r={r} now={now} locale={s.locale} /></div>)}</ul></section>}
            <section aria-labelledby="r-up"><h2 id="r-up" className="group-label">Demnächst</h2>{upcoming.length ? <ul className="list card card-flush">{upcoming.map((r) => <ReminderItem key={r.id} r={r} now={now} locale={s.locale} />)}</ul> : <p className="muted small">Keine anstehenden Erinnerungen.</p>}</section>
            {done.length > 0 && <details className="disclosure"><summary>Erledigt ({done.length})</summary><div className="disclosure-body"><ul className="list card card-flush">{done.map((r) => <ReminderItem key={r.id} r={r} now={now} locale={s.locale} />)}</ul></div></details>}
          </>
        )}
      </div>
      <NewReminderDialog open={creating} onClose={() => setCreating(false)} today={today} locale={s.locale} />
    </div>
  );
}

function NewReminderDialog({ open, onClose, today, locale }: { open: boolean; onClose: () => void; today: string; locale: string }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('09:00');
  const [repeat, setRepeat] = useState<RecurrenceRule | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!title.trim()) return setErr('Bitte einen Titel eingeben.');
    await createReminder({ title, date, time, repeat: repeat ?? undefined });
    setTitle('');
    setRepeat(null);
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title="Neue Erinnerung" initialFocus="#nr-title" footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" onClick={save}>{t.common.save}</button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {err && <div className="callout error" role="alert">{err}</div>}
        <div className="field"><label htmlFor="nr-title">{t.common.title}</label><input id="nr-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="nr-d">{t.common.date}</label><input id="nr-d" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="field"><label htmlFor="nr-t">{t.common.time}</label><input id="nr-t" type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></div>
        </div>
        <label className="check"><input type="checkbox" checked={!!repeat} onChange={(e) => setRepeat(e.target.checked ? { freq: 'daily', interval: 1 } : null)} /> Wiederholen</label>
        {repeat && <RecurrenceEditor value={repeat} onChange={setRepeat} locale={locale} idPrefix="nr" />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

