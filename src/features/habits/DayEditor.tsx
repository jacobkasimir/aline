import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import type { Habit, HabitOutcome } from '../../db/types';
import { dayState, logId, metricProgress, versionAt, isWeeklySchedule } from '../../domain/habits';
import { formatDateKey, type DateKey } from '../../domain/dates';
import { setBinary, setLogNote, setMetricValue, setOutcome } from '../../db/services/habits';
import { Dialog } from '../../ui/Dialog';
import { DurationInput, NumberInput } from '../../ui/inputs';
import { useSettings, useToday } from '../../app/context';
import { t } from '../../i18n/de';
import { formatMetricValue } from './format';
import { RangeSlider } from '../../ui/gestures';
import { sliderMax } from '../../ui/gestures/math';

/**
 * Edit one day's record: measurements, explicit outcome and note. Measurements
 * and the outcome override are stored separately; changing one never rewrites the other.
 */
export function DayEditor({ habit, date, onClose }: { habit: Habit | null; date: DateKey | null; onClose: () => void }) {
  const s = useSettings();
  const today = useToday();
  const log = useLiveQuery(() => (habit && date ? db.habitLogs.get(logId(habit.id, 'day', date)) : undefined), [habit?.id, date]);
  const [note, setNote] = useState('');
  useEffect(() => setNote(log?.note ?? ''), [log?.note, date]);
  if (!habit || !date) return null;
  const version = versionAt(habit, date < habit.startDate ? habit.startDate : date);
  const state = dayState(habit, date, log, today);
  const progress = metricProgress(habit, version, log);
  const outcome = log?.outcome ?? null;
  const future = date > today;
  const setOut = (o: HabitOutcome | null) => setOutcome(habit.id, date, o);
  return (
    <Dialog open onClose={onClose} title={`${habit.name} · ${formatDateKey(date, s.locale, { weekday: 'long', day: 'numeric', month: 'long' })}`} footer={<button className="btn btn-primary" onClick={async () => { if ((log?.note ?? '') !== note) await setLogNote(habit.id, date, note); onClose(); }}>{t.common.done}</button>}>
      <p className="small">Status: <strong className={`state-${state}`}>{t.habitState[state]}</strong>{future && ' · Zukünftige Tage können noch nicht erfasst werden.'}</p>
      {!future && (
        <>
          {habit.trackingType === 'binary' && (
            <label className="check"><input type="checkbox" checked={!!log?.completed} onChange={(e) => setBinary(habit.id, date, e.target.checked)} /> Erledigt</label>
          )}
          {habit.metrics.map((m) => {
            const p = progress.find((x) => x.metric.id === m.id);
            const v = log?.values[m.id];
            return (
              <div key={m.id} className="field">
                <label htmlFor={`m-${m.id}`}>{m.name}{p?.target ? ` (Ziel: ${formatMetricValue(m, p.target, s.locale)})` : ''}</label>
                {m.kind === 'duration' ? (
                  <>
                    <DurationInput id={`m-${m.id}`} seconds={typeof v === 'number' ? v : null} onCommit={(x) => setMetricValue(habit.id, date, m.id, x)} />
                    <MetricSlider metricName={m.name} value={typeof v === 'number' ? v : 0} step={DURATION_STEP} target={p?.target} fallbackMax={2 * 3600} format={(x) => formatMetricValue(m, x, s.locale)} onCommit={(x) => setMetricValue(habit.id, date, m.id, x)} />
                  </>
                ) : m.kind === 'number' ? (
                  <>
                    <NumberInput id={`m-${m.id}`} value={typeof v === 'number' ? v : null} onCommit={(x) => setMetricValue(habit.id, date, m.id, x)} />
                    <MetricSlider metricName={m.name} value={typeof v === 'number' ? v : 0} step={m.step && m.step > 0 ? m.step : 1} target={p?.target} format={(x) => formatMetricValue(m, x, s.locale)} onCommit={(x) => setMetricValue(habit.id, date, m.id, x)} />
                  </>
                ) : (
                  <input id={`m-${m.id}`} className="input" defaultValue={typeof v === 'string' ? v : ''} onBlur={(e) => setMetricValue(habit.id, date, m.id, e.target.value)} />
                )}
              </div>
            );
          })}
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 6 }}>Ergebnis festlegen (optional)</legend>
            <div className="chips">
              <button type="button" className="chip" aria-pressed={outcome === null} onClick={() => setOut(null)}>Automatisch</button>
              <button type="button" className="chip" aria-pressed={outcome === 'done'} onClick={() => setOut('done')}>{t.habitState.done}</button>
              <button type="button" className="chip" aria-pressed={outcome === 'inProgress'} onClick={() => setOut('inProgress')}>{t.habitState.partial}</button>
              <button type="button" className="chip" aria-pressed={outcome === 'failed'} onClick={() => setOut('failed')}>{t.habitState.failed}</button>
              <button type="button" className="chip" aria-pressed={outcome === 'skipped'} onClick={() => setOut('skipped')}>{t.habitState.skipped}</button>
            </div>
            <p className="xs muted">„Automatisch“ leitet das Ergebnis aus deinen Messwerten ab. Ein festgelegtes Ergebnis wird separat gespeichert und verändert keine Messwerte. {isWeeklySchedule(version.schedule) ? 'Bei Wochenzielen zählt ein übersprungener Tag nicht zu den verfügbaren Tagen.' : ''}</p>
          </fieldset>
        </>
      )}
      <div className="field">
        <label htmlFor="day-note">Notiz / Beobachtung</label>
        <textarea id="day-note" className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => { if ((log?.note ?? '') !== note) void setLogNote(habit.id, date, note); }} />
      </div>
    </Dialog>
  );
}

/** Five-minute steps for durations (values are seconds). */
const DURATION_STEP = 300;

/** Large slider under the exact input; max = twice the target (or a sensible default), never below the value. */
function MetricSlider({ metricName, value, step, target, fallbackMax, format, onCommit }: { metricName: string; value: number; step: number; target?: number; fallbackMax?: number; format: (v: number) => string; onCommit: (v: number) => void }) {
  const max = target && target > 0 ? sliderMax(target, step, value) : Math.max(fallbackMax ?? 0, sliderMax(undefined, step, value));
  return <RangeSlider label={`${metricName} mit Schieberegler`} value={value} min={0} max={max} step={step} target={target} format={format} onCommit={onCommit} />;
}
