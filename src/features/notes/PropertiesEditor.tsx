/** Obsidian-style properties (YAML frontmatter): name, type and value per row. */
import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { NoteProperties, PropertyValue } from '../../db/types';
import { emptyValueFor, propertyKind, type PropertyKind } from '../../domain/markdown';

const KINDS: { k: PropertyKind; label: string }[] = [
  { k: 'text', label: 'Text' },
  { k: 'number', label: 'Zahl' },
  { k: 'checkbox', label: 'Kontrollkästchen' },
  { k: 'date', label: 'Datum' },
  { k: 'datetime', label: 'Datum & Uhrzeit' },
  { k: 'list', label: 'Liste' },
];

function convert(v: PropertyValue, to: PropertyKind): PropertyValue {
  const text = Array.isArray(v) ? v.join(', ') : v === null ? '' : String(v);
  switch (to) {
    case 'number': return Number(text.replace(',', '.')) || 0;
    case 'checkbox': return v === true || text === 'true' || text === 'ja';
    case 'list': return text ? text.split(',').map((s) => s.trim()).filter(Boolean) : [];
    case 'date': return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
    case 'datetime': return /^\d{4}-\d{2}-\d{2}/.test(text) ? `${text.slice(0, 10)}T${text.slice(11, 16) || '09:00'}` : '';
    default: return text;
  }
}

function KeyInput({ name, taken, onRename }: { name: string; taken: (n: string) => boolean; onRename: (n: string) => void }) {
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  const commit = () => {
    const n = v.trim().replace(/:/g, '');
    if (!n || n === name || taken(n)) setV(name);
    else onRename(n);
  };
  return <input className="input input-sm prop-key" aria-label="Name der Eigenschaft" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />;
}

function ValueInput({ name, value, onChange }: { name: string; value: PropertyValue; onChange: (v: PropertyValue) => void }) {
  const kind = propertyKind(value);
  const label = `Wert von ${name}`;
  if (kind === 'checkbox') return <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (kind === 'number') return <input className="input input-sm" type="number" step="any" aria-label={label} value={String(value)} onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />;
  if (kind === 'date') return <input className="input input-sm" type="date" aria-label={label} value={String(value)} onChange={(e) => onChange(e.target.value)} />;
  if (kind === 'datetime') return <input className="input input-sm" type="datetime-local" aria-label={label} value={String(value).slice(0, 16)} onChange={(e) => onChange(e.target.value)} />;
  if (kind === 'list') return <input className="input input-sm" aria-label={`${label} (durch Komma getrennt)`} placeholder="Eintrag, Eintrag" value={(value as string[]).join(', ')} onChange={(e) => onChange(e.target.value.split(',').map((s) => s.trimStart()).filter((s, i, a) => s || i === a.length - 1))} onBlur={(e) => onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} />;
  return <input className="input input-sm" aria-label={label} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
}

export function PropertiesEditor({ value, onChange }: { value: NoteProperties; onChange: (v: NoteProperties) => void }) {
  const entries = Object.entries(value);
  const set = (k: string, v: PropertyValue) => onChange({ ...value, [k]: v });
  const rename = (from: string, to: string) => onChange(Object.fromEntries(entries.map(([k, v]) => [k === from ? to : k, v])));
  const remove = (k: string) => onChange(Object.fromEntries(entries.filter(([x]) => x !== k)));
  const add = () => {
    let k = 'eigenschaft';
    for (let i = 2; k in value; i++) k = `eigenschaft ${i}`;
    onChange({ ...value, [k]: '' });
  };
  return (
    <section className="props" aria-label="Eigenschaften">
      {entries.length > 0 && (
        <div className="props-grid">
          {entries.map(([k, v]) => (
            <div className="props-row" key={k}>
              <KeyInput name={k} taken={(n) => n in value} onRename={(n) => rename(k, n)} />
              <select className="select input-sm prop-kind" aria-label={`Typ von ${k}`} value={propertyKind(v)} onChange={(e) => set(k, convert(v, e.target.value as PropertyKind) ?? emptyValueFor(e.target.value as PropertyKind))}>
                {KINDS.map((x) => <option key={x.k} value={x.k}>{x.label}</option>)}
              </select>
              <div className="prop-value"><ValueInput name={k} value={v} onChange={(nv) => set(k, nv)} /></div>
              <button type="button" className="icon-btn icon-btn-sm" aria-label={`Eigenschaft ${k} entfernen`} onClick={() => remove(k)}><X size={14} /></button>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn btn-sm btn-ghost" onClick={add}><Plus size={14} /> Eigenschaft hinzufügen</button>
    </section>
  );
}
