import type { Frequency, RecurrenceRule } from '../domain/recurrence';
import { isoWeekdayNames } from '../domain/dates';
import { t } from '../i18n/de';

export function RecurrenceEditor({ value, onChange, locale, idPrefix }: { value: RecurrenceRule; onChange: (r: RecurrenceRule) => void; locale: string; idPrefix: string }) {
  const names = isoWeekdayNames(locale, 'short');
  const unit = t.freqUnit[value.freq];
  return (
    <div className="stack-sm">
      <div className="row-wrap">
        <label className="row" htmlFor={`${idPrefix}-int`}>Alle</label>
        <input id={`${idPrefix}-int`} className="input num" style={{ width: 70 }} type="number" min={1} max={999} value={value.interval} onChange={(e) => onChange({ ...value, interval: Math.max(1, Number(e.target.value) || 1) })} />
        <label htmlFor={`${idPrefix}-freq`} className="sr-only">Einheit</label>
        <select id={`${idPrefix}-freq`} className="select" style={{ width: 'auto' }} value={value.freq} onChange={(e) => onChange({ ...value, freq: e.target.value as Frequency, byWeekday: undefined })}>
          {(['daily', 'weekly', 'monthly', 'yearly'] as Frequency[]).map((f) => <option key={f} value={f}>{value.interval === 1 ? t.freqUnit[f][0] : t.freqUnit[f][1]}</option>)}
        </select>
        <span className="muted small">({value.interval === 1 ? t.freq[value.freq] : `alle ${value.interval} ${unit[1]}`})</span>
      </div>
      {value.freq === 'weekly' && (
        <div className="weekday-picker" role="group" aria-label="Wochentage">
          {names.map((n, i) => {
            const on = value.byWeekday?.includes(i) ?? false;
            return <button key={i} type="button" aria-pressed={on} onClick={() => onChange({ ...value, byWeekday: on ? (value.byWeekday ?? []).filter((d) => d !== i) : [...(value.byWeekday ?? []), i].sort() })}>{n}</button>;
          })}
        </div>
      )}
      {value.freq === 'monthly' && <p className="hint small muted">Fällt der Tag in einem Monat weg (z. B. der 31.), wird der letzte Tag des Monats verwendet.</p>}
      <div className="row-wrap">
        <label htmlFor={`${idPrefix}-until`} className="small">Endet am (optional)</label>
        <input id={`${idPrefix}-until`} type="date" className="input" style={{ width: 'auto' }} value={value.until ?? ''} onChange={(e) => onChange({ ...value, until: e.target.value || undefined })} />
      </div>
    </div>
  );
}

export function describeRule(r: RecurrenceRule, locale: string): string {
  const names = isoWeekdayNames(locale, 'short');
  const base = r.interval === 1 ? t.freq[r.freq] : `Alle ${r.interval} ${t.freqUnit[r.freq][1]}`;
  const days = r.freq === 'weekly' && r.byWeekday?.length ? ` (${r.byWeekday.map((d) => names[d]).join(', ')})` : '';
  return `${base}${days}${r.until ? ` bis ${r.until}` : ''}`;
}
