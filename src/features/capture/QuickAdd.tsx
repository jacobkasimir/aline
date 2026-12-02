import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarCheck2, CheckSquare, Bell, NotebookText, TrendingDown, TrendingUp } from 'lucide-react';
import { db } from '../../db/db';
import { Dialog } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { useSettings, useToday } from '../../app/context';
import { createTask } from '../../db/services/tasks';
import { createNote } from '../../db/services/notes';
import { createTransaction, ensureDefaultCategories } from '../../db/services/finance';
import { createReminder } from '../../db/services/reminders';
import { createHabit } from '../../db/services/habits';
import { parseGermanDate } from '../../domain/dateParse';
import { formatDateKey, addDays } from '../../domain/dates';
import { MoneyInput } from '../../ui/inputs';
import { t } from '../../i18n/de';

export type QuickKind = 'task' | 'habit' | 'note' | 'expense' | 'income' | 'reminder';

const KINDS: { id: QuickKind; label: string; icon: typeof CheckSquare }[] = [
  { id: 'task', label: 'Aufgabe', icon: CheckSquare },
  { id: 'habit', label: 'Gewohnheit', icon: CalendarCheck2 },
  { id: 'note', label: 'Notiz', icon: NotebookText },
  { id: 'expense', label: 'Ausgabe', icon: TrendingDown },
  { id: 'income', label: 'Einnahme', icon: TrendingUp },
  { id: 'reminder', label: 'Erinnerung', icon: Bell },
];

export function QuickAdd({ kind, onClose, onKindChange }: { kind: QuickKind | null; onClose: () => void; onKindChange: (k: QuickKind) => void }) {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [useParsed, setUseParsed] = useState(true);
  const [amount, setAmount] = useState<number | null>(null);
  const [amountErr, setAmountErr] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string>('');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('09:00');
  const [error, setError] = useState<string | null>(null);
  const categories = useLiveQuery(() => db.categories.orderBy('order').toArray(), []) ?? [];

  useEffect(() => {
    if (kind) {
      setTitle('');
      setAmount(null);
      setAmountErr(null);
      setError(null);
      setDate(kind === 'reminder' ? addDays(today, 0) : today);
      setUseParsed(true);
      if (kind === 'expense' || kind === 'income') void ensureDefaultCategories();
    }
  }, [kind, today]);

  const parsed = kind === 'task' ? parseGermanDate(title, today) : null;
  const txKind = kind === 'income' ? 'income' : 'expense';

  const submit = async () => {
    setError(null);
    try {
      switch (kind) {
        case 'task': {
          const p = parsed && useParsed ? parsed : null;
          const text = p ? p.rest : title;
          if (!text.trim()) return setError('Bitte einen Titel eingeben.');
          await createTask({ title: text, dueDate: p?.date });
          toast(p ? `Aufgabe für ${formatDateKey(p.date, s.locale, { weekday: 'short', day: 'numeric', month: 'short' })} erstellt` : 'Aufgabe im Eingang erstellt');
          break;
        }
        case 'note': {
          const n = await createNote({ title: title.trim() });
          onClose();
          navigate(`/notes/${n.id}`);
          return;
        }
        case 'habit': {
          if (!title.trim()) return setError('Bitte einen Namen eingeben.');
          const h = await createHabit({ name: title, groupId: null, icon: 'circle', startDate: today, trackingType: 'binary', metrics: [], version: { schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' } });
          toast('Gewohnheit erstellt', { action: { label: 'Anpassen', run: () => navigate(`/habits/${h.id}?edit=1`) } });
          break;
        }
        case 'expense':
        case 'income': {
          if (amount === null || amount <= 0) return setError(amountErr ?? 'Bitte einen Betrag größer 0 eingeben.');
          await createTransaction({ type: txKind, amountMinor: amount, currency: s.currency, title, categoryId: categoryId || null, date });
          toast(kind === 'income' ? 'Einnahme gespeichert' : 'Ausgabe gespeichert');
          break;
        }
        case 'reminder': {
          if (!title.trim()) return setError('Bitte einen Titel eingeben.');
          await createReminder({ title, date, time });
          toast('Erinnerung gespeichert');
          break;
        }
      }
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={!!kind} onClose={onClose} title="Schnell erfassen" initialFocus="#qa-title, #qa-amount" footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" onClick={submit}>{t.common.save}</button></>}>
      <div className="segmented" role="tablist" aria-label="Art des Eintrags" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
        {KINDS.map((k) => {
          const I = k.icon;
          return <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} onClick={() => onKindChange(k.id)}><I size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> {k.label}</button>;
        })}
      </div>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {error && <div className="callout error" role="alert">{error}</div>}
        {(kind === 'expense' || kind === 'income') && (
          <div className="field">
            <label htmlFor="qa-amount">Betrag</label>
            <MoneyInput id="qa-amount" value={amount} currency={s.currency} locale={s.locale} required onChange={(v, err) => { setAmount(v); setAmountErr(err); }} invalidMessage={amountErr} />
            {amountErr && <span className="error-text">{amountErr}</span>}
          </div>
        )}
        <div className="field">
          <label htmlFor="qa-title">{kind === 'habit' ? 'Name' : kind === 'expense' || kind === 'income' ? 'Beschreibung' : t.common.title}</label>
          <input id="qa-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'task' ? 'z. B. „Rechnung bezahlen morgen“' : ''} autoComplete="off" maxLength={500} />
          {kind === 'task' && parsed && (
            <label className="check small">
              <input type="checkbox" checked={useParsed} onChange={(e) => setUseParsed(e.target.checked)} />
              <span>„{parsed.matched}“ als Fälligkeitsdatum verwenden: <strong>{formatDateKey(parsed.date, s.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong></span>
            </label>
          )}
          {kind === 'task' && !parsed && <span className="hint">Nur ein Titel genügt. Ohne Datum landet die Aufgabe im Eingang.</span>}
          {kind === 'habit' && <span className="hint">Wird als tägliche Gewohnheit angelegt. Details kannst du danach anpassen.</span>}
        </div>
        {(kind === 'expense' || kind === 'income') && (
          <div className="form-grid">
            <div className="field">
              <label htmlFor="qa-cat">Kategorie</label>
              <select id="qa-cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Ohne Kategorie</option>
                {categories.filter((c) => c.kind === txKind && !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="qa-date">{t.common.date}</label>
              <input id="qa-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
        )}
        {kind === 'reminder' && (
          <div className="form-grid">
            <div className="field"><label htmlFor="qa-rdate">{t.common.date}</label><input id="qa-rdate" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div className="field"><label htmlFor="qa-rtime">{t.common.time}</label><input id="qa-rtime" type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></div>
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

