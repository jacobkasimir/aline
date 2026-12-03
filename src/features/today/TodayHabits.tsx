/**
 * Today's habits widget with a day switcher: ‹ / › buttons and a horizontal swipe on the card go
 * back up to six days (to catch up on yesterday) and forward to today. Groups are collapsible.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import type { Habit, HabitGroup, HabitLog } from '../../db/types';
import { addDays, formatRelativeDay, type DateKey } from '../../domain/dates';
import { dayState, isRelevantOn, logId } from '../../domain/habits';
import { t } from '../../i18n/de';
import { Collapsible, PERIOD_SWIPE_CLASS, usePeriodSwipe } from '../../ui/gestures';
import { HabitTracker } from '../habits/HabitTracker';
import { groupedHabits } from '../habits/HabitsPage';
import './today.css';

export const HABIT_DAYS_BACK = 6;

export function TodayHabits({ habits, groups, logs, today, locale, weekStart, compact, onEditDay }: {
  habits: Habit[]; groups: HabitGroup[]; logs: HabitLog[]; today: DateKey; locale: string; weekStart: number; compact: boolean; onEditDay: (habitId: string, date: DateKey) => void;
}) {
  const [date, setDate] = useState(today);
  useEffect(() => setDate(today), [today]);
  const earliest = addDays(today, -HABIT_DAYS_BACK);
  const period = usePeriodSwipe<HTMLDivElement>({
    onPrev: () => setDate((d) => (d > earliest ? addDays(d, -1) : d)),
    onNext: () => setDate((d) => (d < today ? addDays(d, 1) : d)),
    canPrev: date > earliest,
    canNext: date < today,
  });
  const logIdx = useMemo(() => new Map(logs.map((l) => [l.id, l])), [logs]);
  const due = habits.filter((h) => isRelevantOn(h, date));
  const done = due.filter((h) => dayState(h, date, logIdx.get(logId(h.id, 'day', date)), today) === 'done').length;
  const label = formatRelativeDay(date, today, locale);

  return (
    <section className="card card-flush" aria-labelledby="w-habits">
      <div className="card-head" style={{ padding: '16px 20px 4px' }}>
        <h2 id="w-habits" className="card-title-row"><ListChecks size={16} /> {t.widget.habits}</h2>
        {due.length > 0 && <span className="small muted num">{done}/{due.length} geschafft</span>}
      </div>
      <div className="today-habit-days" role="group" aria-label="Tag für Gewohnheiten">
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Vorheriger Tag" disabled={date <= earliest} onClick={() => period.go(-1)}><ChevronLeft size={16} /></button>
        <span className="today-habit-day" aria-live="polite">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Nächster Tag" disabled={date >= today} onClick={() => period.go(1)}><ChevronRight size={16} /></button>
        {date !== today && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDate(today)}>{t.common.today}</button>}
      </div>
      <div ref={period.ref} className={PERIOD_SWIPE_CLASS} {...period.handlers}>
        {due.length === 0 ? (
          <p className="small muted" style={{ padding: '0 20px 16px' }}>{habits.length ? (date === today ? 'Heute ist keine Gewohnheit geplant.' : 'An diesem Tag war keine Gewohnheit geplant.') : <>Noch keine Gewohnheiten. <Link to="/habits">Jetzt anlegen</Link></>}</p>
        ) : (
          groupedHabits(due, groups).map(({ group, path, habits: hs }) => (
            <Collapsible key={group?.id ?? 'none'} storageKey={`today:habits:${group?.id ?? 'none'}`} title={path} count={hs.length} className="today-habit-group">
              {hs.map((h) => <HabitTracker key={h.id} habit={h} date={date} today={today} log={logIdx.get(logId(h.id, 'day', date))} weekLogs={logs.filter((l) => l.habitId === h.id)} locale={locale} weekStart={weekStart} onEditDay={(d) => onEditDay(h.id, d)} compact={compact} />)}
            </Collapsible>
          ))
        )}
      </div>
    </section>
  );
}
