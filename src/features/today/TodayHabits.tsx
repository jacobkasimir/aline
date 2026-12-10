/**
 * Today's habits: the card lists only the top-level groups with their progress; each one unfolds in
 * place. „Alle öffnen“ shows everything in a dialog with one tab per group. Card and dialog share
 * the selected day: ‹ / › buttons and a horizontal swipe go back up to six days and forward to today.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ListChecks, Maximize2 } from 'lucide-react';
import type { Habit, HabitGroup, HabitLog } from '../../db/types';
import { addDays, formatRelativeDay, type DateKey } from '../../domain/dates';
import { dayState, isRelevantOn, logId } from '../../domain/habits';
import { t } from '../../i18n/de';
import { Ring, Tabs } from '../../ui/Basics';
import { Dialog } from '../../ui/Dialog';
import { Collapsible, PERIOD_SWIPE_CLASS, usePeriodSwipe } from '../../ui/gestures';
import { HabitTracker } from '../habits/HabitTracker';
import { habitAreas, type HabitArea } from '../habits/groups';
import './today.css';

const HABIT_DAYS_BACK = 6;

export function TodayHabits({ habits, groups, logs, today, locale, weekStart, compact, onEditDay }: {
  habits: Habit[]; groups: HabitGroup[]; logs: HabitLog[]; today: DateKey; locale: string; weekStart: number; compact: boolean; onEditDay: (habitId: string, date: DateKey) => void;
}) {
  const [date, setDate] = useState(today);
  useEffect(() => setDate(today), [today]);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const tabsId = useId();
  const logIdx = useMemo(() => new Map(logs.map((l) => [l.id, l])), [logs]);
  const due = habits.filter((h) => isRelevantOn(h, date));
  const areas = habitAreas(due, groups);
  // A group without habits on the selected day has no tab; fall back to the first one.
  const active = areas.find((a) => a.id === tab) ?? areas[0];
  const doneIn = (hs: Habit[]) => hs.filter((h) => dayState(h, date, logIdx.get(logId(h.id, 'day', date)), today) === 'done').length;

  const days = { date, setDate, today, locale };
  const empty = <p className="small muted today-habit-empty">{habits.length ? (date === today ? 'Heute ist keine Gewohnheit geplant.' : 'An diesem Tag war keine Gewohnheit geplant.') : <>Noch keine Gewohnheiten. <Link to="/habits">Jetzt anlegen</Link></>}</p>;
  const rows = (area: HabitArea) => area.sections.map((s) => (
    <div key={s.group?.id ?? 'none'}>
      {s.path && <h3 className="group-label today-habit-sub">{s.path}</h3>}
      {s.habits.map((h) => <HabitTracker key={h.id} habit={h} date={date} today={today} log={logIdx.get(logId(h.id, 'day', date))} weekLogs={logs.filter((l) => l.habitId === h.id)} locale={locale} weekStart={weekStart} onEditDay={(d) => onEditDay(h.id, d)} compact={compact} />)}
    </div>
  ));

  return (
    <section className="card card-flush" aria-labelledby="w-habits">
      <div className="card-head">
        <h2 id="w-habits" className="card-title-row"><ListChecks size={16} /> {t.widget.habits}</h2>
        {habits.length > 0 && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(true)}><Maximize2 size={14} /> Alle öffnen</button>}
      </div>
      <HabitDays {...days} summary={due.length > 0 && `${doneIn(due)}/${due.length} geschafft`}>
        {areas.length === 0 ? empty : areas.map((a) => (
          // Without groups there is nothing to summarise: show the habits right away.
          <Collapsible key={a.id} storageKey={`today:habits:${a.id}`} title={a.name} defaultOpen={areas.length === 1 && a.id === 'none'} className="today-habit-group"
            headerExtra={<Progress done={doneIn(a.habits)} total={a.habits.length} />}>
            {rows(a)}
          </Collapsible>
        ))}
      </HabitDays>

      <Dialog open={open} onClose={() => setOpen(false)} title={t.nav.habits} size="wide" className="habits-dialog">
        {active && <Tabs id={tabsId} label="Gruppen" value={active.id} onChange={setTab} options={areas.map((a) => ({ value: a.id, label: <>{a.name} <span className="today-habit-count num">{doneIn(a.habits)}/{a.habits.length}</span></> }))} />}
        <HabitDays {...days}>
          {active ? <div id={`${tabsId}-panel`} role="tabpanel" aria-label={active.name} className="card card-flush">{rows(active)}</div> : empty}
        </HabitDays>
      </Dialog>
    </section>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  return (
    <span className="today-habit-progress">
      <span className="num" aria-label={`${done} von ${total} geschafft`}>{done}/{total}</span>
      <Ring ratio={done / total} done={done === total} size={22} />
    </span>
  );
}

/** Day switcher (buttons) above content that can be swiped to the previous or next day. */
function HabitDays({ date, setDate, today, locale, summary, children }: { date: DateKey; setDate: (d: DateKey) => void; today: DateKey; locale: string; summary?: ReactNode; children: ReactNode }) {
  const canPrev = date > addDays(today, -HABIT_DAYS_BACK);
  const canNext = date < today;
  const period = usePeriodSwipe<HTMLDivElement>({ onPrev: () => setDate(addDays(date, -1)), onNext: () => setDate(addDays(date, 1)), canPrev, canNext });
  const label = formatRelativeDay(date, today, locale);
  return (
    <div>
      <div className="today-habit-days" role="group" aria-label="Tag für Gewohnheiten">
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Vorheriger Tag" disabled={!canPrev} onClick={() => period.go(-1)}><ChevronLeft size={16} /></button>
        <span className="today-habit-day" aria-live="polite">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Nächster Tag" disabled={!canNext} onClick={() => period.go(1)}><ChevronRight size={16} /></button>
        {canNext && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDate(today)}>{t.common.today}</button>}
        {summary && <span className="small muted num today-habit-summary">{summary}</span>}
      </div>
      <div ref={period.ref} className={PERIOD_SWIPE_CLASS} {...period.handlers}>{children}</div>
    </div>
  );
}
