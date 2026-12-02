import { useEffect, useState, type InputHTMLAttributes } from 'react';
import { X } from 'lucide-react';
import { minorToInputString, parseMoneyInput } from '../domain/money';

/** Currency input that parses locale decimal strings into integer minor units without floats. */
export function MoneyInput({ value, currency, locale, onChange, id, required, invalidMessage, autoFocus, describedBy }: {
  value: number | null;
  currency: string;
  locale: string;
  onChange: (minor: number | null, error: string | null) => void;
  id?: string;
  required?: boolean;
  invalidMessage?: string | null;
  autoFocus?: boolean;
  describedBy?: string;
}) {
  const [text, setText] = useState(value === null ? '' : minorToInputString(value, currency, locale));
  useEffect(() => {
    // Resync when the external value changes to something different from what we parsed.
    const parsed = parseMoneyInput(text, currency, locale);
    const cur = parsed.ok ? parsed.amountMinor : null;
    if (cur !== value) setText(value === null ? '' : minorToInputString(value, currency, locale));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, currency]);
  return (
    <div className="input-group">
      <input
        id={id}
        className="input num"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        required={required}
        autoFocus={autoFocus}
        aria-invalid={invalidMessage ? true : undefined}
        aria-describedby={describedBy}
        placeholder={locale.startsWith('en') ? '0.00' : '0,00'}
        onChange={(e) => {
          setText(e.target.value);
          const r = parseMoneyInput(e.target.value, currency, locale);
          if (r.ok) onChange(r.amountMinor, null);
          else onChange(null, r.error === 'empty' ? (required ? 'Bitte einen Betrag eingeben.' : null) : r.error === 'precision' ? 'Zu viele Nachkommastellen für diese Währung.' : r.error === 'range' ? 'Betrag ist zu groß.' : 'Ungültiger Betrag.');
        }}
      />
      <span className="addon">{currency}</span>
    </div>
  );
}

/** Decimal number input for habit quantities (accepts comma or dot). */
export function NumberInput({ value, onCommit, ...rest }: { value: number | null; onCommit: (v: number | null) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const fmt = (v: number | null) => (v === null ? '' : String(v).replace('.', ','));
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const commit = () => {
    const s = text.trim().replace(/\s/g, '').replace(',', '.');
    if (!s) return onCommit(null);
    const n = Number(s);
    if (Number.isFinite(n)) onCommit(n);
    else setText(fmt(value));
  };
  return <input {...rest} className={`input num ${rest.className ?? ''}`} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } rest.onKeyDown?.(e); }} />;
}

/** Duration input "h:mm" or minutes. Value in seconds. */
export function DurationInput({ seconds, onCommit, id, label }: { seconds: number | null; onCommit: (s: number | null) => void; id?: string; label?: string }) {
  const fmt = (s: number | null) => (s === null ? '' : `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`);
  const [text, setText] = useState(fmt(seconds));
  useEffect(() => setText(fmt(seconds)), [seconds]);
  const commit = () => {
    const s = text.trim();
    if (!s) return onCommit(null);
    const m = /^(\d+):([0-5]?\d)$/.exec(s);
    if (m) return onCommit(Number(m[1]) * 3600 + Number(m[2]) * 60);
    const mins = Number(s.replace(',', '.'));
    if (Number.isFinite(mins) && mins >= 0) return onCommit(Math.round(mins * 60));
    setText(fmt(seconds));
  };
  return <input id={id} aria-label={label} className="input num" placeholder="h:mm oder Minuten" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, '0')} min`;
}

export function TagInput({ value, onChange, suggestions = [], id }: { value: string[]; onChange: (tags: string[]) => void; suggestions?: string[]; id?: string }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const tag = raw.trim().replace(/^#/, '').replace(/\s+/g, '-').slice(0, 40);
    if (tag && !value.includes(tag)) onChange([...value, tag]);
    setText('');
  };
  const listId = id ? `${id}-list` : undefined;
  return (
    <div className="stack-sm">
      {value.length > 0 && (
        <div className="chips">
          {value.map((tag) => (
            <span key={tag} className="chip">#{tag}<button type="button" className="icon-btn icon-btn-sm" style={{ width: 20, height: 20 }} aria-label={`Schlagwort ${tag} entfernen`} onClick={() => onChange(value.filter((x) => x !== tag))}><X size={12} /></button></span>
          ))}
        </div>
      )}
      <input id={id} className="input" list={listId} value={text} placeholder="Schlagwort eingeben und Enter drücken" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(text); } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1)); }} onBlur={() => text && add(text)} />
      {listId && <datalist id={listId}>{suggestions.filter((s) => !value.includes(s)).map((s) => <option key={s} value={s} />)}</datalist>}
    </div>
  );
}
