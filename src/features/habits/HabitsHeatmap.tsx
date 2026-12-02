/**
 * Colour overview: one cell per day for the last five weeks, coloured by how many of the
 * habits due that day were achieved. Green = all, light green = most, amber = some or
 * in progress, red = none, empty = nothing due.
 */
import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import type { Habit } from '../../db/types';
import { dayState, logId, indexLogs } from '../../domain/habits';
import { addDays, formatDateKey, startOfWeek, weekdayNames, type DateKey } from '../../domain/dates';

type Level = 'none' | 'all' | 'most' | 'some' | 'zero' | 'open';

const LABEL: Record<Level, string> = { all: 'Alles geschafft', most: 'Überwiegend geschafft', some: 'Teilweise / in Arbeit', zero: 'Nichts geschafft', open: 'Heute noch offen', none: 'Nichts geplant' };

export function HabitsHeatmap({ habits, today, locale, weekStart }: { habits: Habit[]; today: DateKey; locale: string; weekStart: number }) {
  const from = addDays(startOfWeek(today, weekStart), -28);
  const days = useMemo(() => Array.from({ length: 35 }, (_, i) => addDays(from, i)), [from]);
  const logs = useLiveQuery(() => db.habitLogs.where('date').between(from, addDays(from, 34), true, true).toArray(), [from]);
  const cells = useMemo(() => {
    const idx = indexLogs(logs ?? []);
    return days.map((d) => {
      if (d > today) return { d, level: 'none' as Level, done: 0, due: 0, future: true };
      let done = 0;
      let partial = 0;
      let due = 0;
      for (const h of habits) {
        const st = dayState(h, d, idx.get(logId(h.id, 'day', d)), today);
        if (!['done', 'partial', 'failed', 'missed', 'open'].includes(st)) continue;
        due++;
        if (st === 'done') done++;
        else if (st === 'partial') partial++;
      }
      let level: Level = 'none';
      if (due) {
        const r = done / due;
        if (r === 1) level = 'all';
        else if (r >= 0.6) level = 'most';
        else if (done || partial) level = 'some';
        else level = d === today ? 'open' : 'zero';
      }
      return { d, level, done, due, future: false };
    });
  }, [days, habits, logs, today]);

  const names = weekdayNames(locale, weekStart, 'narrow');
  const total = cells.filter((c) => !c.future && c.due).reduce((a, c) => ({ done: a.done + c.done, due: a.due + c.due }), { done: 0, due: 0 });
  if (!habits.length) return null;
  return (
    <section className="card heatmap-card" aria-labelledby="hm-h">
      <div className="card-head">
        <h2 id="hm-h">Überblick · 5 Wochen</h2>
        {total.due > 0 && <span className="small muted">{Math.round((total.done / total.due) * 100)} % geschafft</span>}
      </div>
      <div className="heatmap" role="grid" aria-label="Farbüberblick der letzten fünf Wochen">
        <div className="heatmap-row" role="row">{names.map((n, i) => <span key={i} className="heatmap-head" role="columnheader">{n}</span>)}</div>
        {Array.from({ length: 5 }, (_, w) => (
          <div className="heatmap-row" role="row" key={w}>
            {cells.slice(w * 7, w * 7 + 7).map((c) => {
              const text = `${formatDateKey(c.d, locale, { weekday: 'long', day: 'numeric', month: 'long' })}: ${c.future ? 'noch nicht' : c.due ? `${c.done} von ${c.due} geschafft` : LABEL.none}`;
              return <span key={c.d} role="gridcell" className="heatmap-cell" data-level={c.future ? 'future' : c.level} data-today={c.d === today} title={text} aria-label={text}>{Number(c.d.slice(8))}</span>;
            })}
          </div>
        ))}
      </div>
      <div className="legend heatmap-legend" aria-hidden>
        {(['all', 'most', 'some', 'zero', 'none'] as Level[]).map((l) => <span key={l}><span className="heatmap-cell heatmap-swatch" data-level={l} />{LABEL[l]}</span>)}
      </div>
    </section>
  );
}
