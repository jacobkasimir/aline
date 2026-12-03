import { haptic } from '../../app/haptics';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Hourglass, Minus, Pause, Play, Plus, Square, X } from 'lucide-react';
import type { Habit, HabitLog } from '../../db/types';
import { dayState, evaluatePeriods, isWeeklySchedule, measuredComplete, metricProgress, primaryMetric, timerElapsedMs, versionAt, type PeriodResult } from '../../domain/habits';
import { startOfWeek, type DateKey } from '../../domain/dates';
import { incrementMetric, pauseTimer, setDayStatus, setOutcome, startTimer, stopTimer, discardTimer, type DayStatus } from '../../db/services/habits';
import { useNow } from '../../app/context';
import { Ring } from '../../ui/Basics';
import { Menu } from '../../ui/Menu';
import { HabitIcon } from '../../ui/HabitIcon';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { formatMetricValue, formatQty } from './format';
import { loopFeedback } from './HabitCard';
import { saveErrorMessage } from '../../app/saveErrors';

function fmtTimer(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** One habit on one date with its primary tracking control and secondary actions. */
export function HabitTracker({ habit, date, today, log, weekLogs, locale, weekStart, onEditDay, compact }: {
  habit: Habit; date: DateKey; today: DateKey; log: HabitLog | undefined; weekLogs: HabitLog[]; locale: string; weekStart: number; onEditDay: (date: DateKey) => void; compact?: boolean;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const version = versionAt(habit, date < habit.startDate ? habit.startDate : date);
  const state = dayState(habit, date, log, today);
  const pm = primaryMetric(habit);
  const progress = metricProgress(habit, version, log);
  const pp = pm ? progress.find((p) => p.metric.id === pm.id) : undefined;
  const timerRunning = !!log?.timer?.runningSince;
  const now = useNow(1000, !!log?.timer);
  const measured = measuredComplete(habit, version, log);
  const weekly = isWeeklySchedule(version.schedule);
  const [busy, setBusy] = useState(false);
  let week: PeriodResult | undefined;
  if (weekly) week = evaluatePeriods(habit, weekLogs.concat(log ? [log] : []), today, weekStart, startOfWeek(date, weekStart)).find((p) => p.start <= date && p.end >= date);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(saveErrorMessage(e), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const isDone = state === 'done';
  const current: DayStatus | null = isDone ? 'done' : state === 'failed' ? 'failed' : state === 'partial' ? 'inProgress' : null;
  // Reached through measurements alone: "Geschafft" is a fact, not a switch.
  const doneByMeasurement = habit.trackingType !== 'binary' && measured && log?.outcome !== 'done';
  const pick = (st: DayStatus) => {
    if (st === 'done' && doneByMeasurement) return;
    const explicit = st === 'done' ? (habit.trackingType === 'binary' ? !!log?.completed : log?.outcome === 'done') : log?.outcome === st;
    haptic(explicit ? 'light' : st === 'done' ? 'success' : st === 'failed' ? 'warning' : 'light'); // within the gesture (iOS)
    return run(async () => {
      await setDayStatus(habit, date, explicit ? null : st);
      if (!explicit) loopFeedback(habit, st, date, today, toast);
    });
  };

  const stateLabel = weekly && week
    ? week.progress?.unit === 'days' ? `${week.progress.value}/${week.progress.required} Tage diese Woche` : `${formatQty(week.progress?.value ?? 0, locale)}/${formatQty(week.progress?.required ?? 0, locale)} diese Woche`
    : t.habitState[state];

  return (
    <div className="habit-row">
      <HabitIcon name={habit.icon} color={habit.color} />
      <div className="habit-main">
        <Link to={`/habits/${habit.id}`} className="habit-name" style={{ color: 'inherit', textDecoration: 'none', display: 'block' }}>{habit.name}</Link>
        <div className="row-meta" style={{ display: 'flex', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
          <span className={`state-pill state-${weekly && week ? (week.state === 'done' ? 'done' : 'partial') : state}`}>{stateLabel}</span>
          {pm && pp && !compact && <span className="muted num">{formatMetricValue(pm, pp.value, locale)}{pp.target ? ` / ${formatMetricValue(pm, pp.target, locale)}` : ''}</span>}
          {habit.preferredTime && !compact && <span className="muted">{habit.preferredTime}</span>}
          {log?.note && <span className="muted" title={log.note}>Notiz</span>}
        </div>
      </div>
      <div className="habit-controls">
        {pm && pm.kind === 'number' && (
          <div className="stepper" role="group" aria-label={`${pm.name} erfassen`}>
            <button type="button" aria-label={`${formatQty(pm.step ?? 1, locale)} ${pm.unit ?? ''} weniger`} disabled={busy || (pp?.value ?? 0) <= 0} onClick={() => run(() => incrementMetric(habit.id, date, pm.id, -(pm.step ?? 1)))}><Minus size={16} /></button>
            <button type="button" className="val" onClick={() => onEditDay(date)} aria-label={`${pm.name}: ${formatMetricValue(pm, pp?.value ?? 0, locale)}. Wert direkt bearbeiten`}>{formatQty(pp?.value ?? 0, locale)}{pp?.target ? `/${formatQty(pp.target, locale)}` : ''}</button>
            <button type="button" aria-label={`${formatQty(pm.step ?? 1, locale)} ${pm.unit ?? ''} mehr`} disabled={busy} onClick={() => run(() => incrementMetric(habit.id, date, pm.id, pm.step ?? 1))}><Plus size={16} /></button>
          </div>
        )}
        {pm && pm.kind === 'duration' && (
          <div className="stepper" role="group" aria-label="Timer">
            {log?.timer ? (
              <>
                <button type="button" aria-label={timerRunning ? 'Timer pausieren' : 'Timer fortsetzen'} onClick={() => run(() => (timerRunning ? pauseTimer(habit.id, date) : startTimer(habit.id, date, pm.id)))}>{timerRunning ? <Pause size={16} /> : <Play size={16} />}</button>
                <span className="val" aria-live="off" role="timer">{fmtTimer(timerElapsedMs(log.timer, now))}</span>
                <button type="button" aria-label="Timer beenden und Zeit übernehmen" onClick={() => run(() => stopTimer(habit.id, date))}><Square size={14} /></button>
              </>
            ) : (
              <>
                <button type="button" aria-label="Timer starten" disabled={date !== today} onClick={() => run(() => startTimer(habit.id, date, pm.id))}><Play size={16} /></button>
                <button type="button" className="val" onClick={() => onEditDay(date)} aria-label="Dauer direkt eingeben">{formatMetricValue(pm, pp?.value ?? 0, locale)}</button>
              </>
            )}
          </div>
        )}
        {pp?.target ? <Ring ratio={pp.ratio} done={isDone} size={30} /> : null}
        {date <= today && (
          <div className="status-switch" role="group" aria-label={`Status von ${habit.name}`}>
            {([
              ['done', 'Geschafft', <Check key="d" size={18} />],
              ['inProgress', 'In Arbeit', <Hourglass key="p" size={16} />],
              ['failed', 'Nicht geschafft', <X key="f" size={18} />],
            ] as const).map(([st, label, icon]) => (
              <button key={st} type="button" className={`status-btn status-${st}`} aria-pressed={current === st} disabled={busy || (st === 'done' && doneByMeasurement)}
                title={st === 'done' && doneByMeasurement ? 'Ziel durch Messwert erreicht' : current === st ? `${label} – zum Zurücksetzen erneut tippen` : label}
                aria-label={`${habit.name}: ${label}${current === st ? ' (aktiv, erneut tippen zum Zurücksetzen)' : ''}`}
                onClick={() => pick(st)}>{icon}</button>
            ))}
          </div>
        )}
        <Menu size="sm" label={`Weitere Aktionen für ${habit.name}`} items={[
          { label: 'Werte & Notiz bearbeiten …', onSelect: () => onEditDay(date) },
          { label: 'Überspringen', disabled: log?.outcome === 'skipped', onSelect: () => run(() => setOutcome(habit.id, date, 'skipped')) },
          ...(log?.outcome ? [{ label: 'Festgelegtes Ergebnis entfernen', onSelect: () => run(() => setOutcome(habit.id, date, null)) }] : []),
          ...(weekly ? (weekLogs.some((l) => l.kind === 'week' && l.outcome === 'skipped' && l.date === startOfWeek(date, weekStart))
            ? [{ label: 'Überspringen der Woche aufheben', onSelect: () => run(() => setOutcome(habit.id, startOfWeek(date, weekStart), null, 'week')) }]
            : [{ label: 'Ganze Woche überspringen', onSelect: () => run(() => setOutcome(habit.id, startOfWeek(date, weekStart), 'skipped', 'week')) }]) : []),
          ...(log?.timer ? [{ label: 'Timer verwerfen', danger: true, onSelect: () => run(() => discardTimer(habit.id, date)) }] : []),
          { separator: true },
          { label: 'Details & Verlauf', onSelect: () => navigate(`/habits/${habit.id}`) },
        ]} />
      </div>
    </div>
  );
}
