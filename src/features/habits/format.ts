import type { Habit, HabitMetric, HabitSchedule } from '../../db/types';
import { isoWeekdayNames } from '../../domain/dates';
import { t } from '../../i18n/de';
import { formatDuration } from '../../ui/inputs';

export function formatQty(v: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v);
}

export function formatMetricValue(m: HabitMetric, v: number, locale: string): string {
  if (m.kind === 'duration') return formatDuration(v);
  return `${formatQty(v, locale)}${m.unit ? ` ${m.unit}` : ''}`;
}

export function describeSchedule(s: HabitSchedule, habit: Habit, locale: string): string {
  switch (s.kind) {
    case 'daily':
      return t.schedule.daily;
    case 'weekdays': {
      const n = isoWeekdayNames(locale, 'short');
      return s.days.length === 7 ? t.schedule.daily : s.days.map((d) => n[d]).join(', ');
    }
    case 'everyN':
      return s.n === 1 ? t.schedule.daily : `Alle ${s.n} Tage`;
    case 'timesPerWeek':
      return `${s.times}× pro Woche`;
    case 'weeklyTarget': {
      const m = habit.metrics.find((x) => x.id === s.metricId);
      return `${m ? formatMetricValue(m, s.target, locale) : s.target} pro Woche`;
    }
  }
}
