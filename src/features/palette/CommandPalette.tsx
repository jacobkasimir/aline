import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, CalendarDays, Moon, Plus, Search, Sun } from 'lucide-react';
import { createPortal } from 'react-dom';
import { buildIndex, normalize, searchIndex, type SearchDoc, type SearchType } from '../../db/services/search';
import { updateSettings } from '../../db/services/settings';
import { openDailyNote } from '../../db/services/notes';
import { NAV } from '../../app/nav';
import { t } from '../../i18n/de';
import type { QuickKind } from '../capture/QuickAdd';

interface Cmd {
  id: string;
  group: string;
  title: string;
  sub?: string;
  icon?: ReactNode;
  run: () => void;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return <>{text}</>;
  const norm = normalize(text);
  // Normalisation keeps length for most Latin text; fall back to plain text otherwise.
  if (norm.length !== text.length) return <>{text}</>;
  const marks: [number, number][] = [];
  for (const term of terms) {
    let i = norm.indexOf(term);
    while (i >= 0) {
      marks.push([i, i + term.length]);
      i = norm.indexOf(term, i + term.length);
    }
  }
  if (!marks.length) return <>{text}</>;
  marks.sort((a, b) => a[0] - b[0]);
  const out: ReactNode[] = [];
  let pos = 0;
  marks.forEach(([a, b], k) => {
    if (a < pos) return;
    out.push(text.slice(pos, a), <mark key={k}>{text.slice(a, b)}</mark>);
    pos = b;
  });
  out.push(text.slice(pos));
  return <>{out}</>;
}

const TYPE_FILTERS: SearchType[] = ['task', 'habit', 'note', 'transaction', 'folder', 'tag'];

export function CommandPalette({ open, onClose, onQuickAdd, navigate }: { open: boolean; onClose: () => void; onQuickAdd: (k: QuickKind) => void; navigate: NavigateFunction }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [types, setTypes] = useState<SearchType[]>([]);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  // Index is (re)built only while open and only when data changes — not per keystroke.
  const docs = useLiveQuery(() => (open ? buildIndex() : Promise.resolve([] as SearchDoc[])), [open]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q), 120);
    return () => window.clearTimeout(id);
  }, [q]);
  useEffect(() => {
    if (open) {
      prevFocus.current = document.activeElement as HTMLElement;
      setQ('');
      setDebounced('');
      setSel(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else prevFocus.current?.focus?.();
  }, [open]);

  const go = (path: string) => {
    onClose();
    navigate(path);
  };
  const commands: Cmd[] = useMemo(() => [
    ...(['task', 'note', 'habit', 'expense', 'income', 'reminder'] as QuickKind[]).map((k) => ({ id: `new-${k}`, group: 'Erstellen', title: `Neu: ${{ task: 'Aufgabe', note: 'Notiz', habit: 'Gewohnheit', expense: 'Ausgabe', income: 'Einnahme', reminder: 'Erinnerung' }[k]}`, icon: <Plus size={16} />, run: () => onQuickAdd(k) })),
    { id: 'daily-note', group: 'Erstellen', title: 'Tagesnotiz öffnen', icon: <CalendarDays size={16} />, run: () => { void openDailyNote().then((n) => go(`/notes/${n.id}`)); } },
    ...Object.values(NAV).map((n) => ({ id: `nav-${n.path}`, group: 'Gehe zu', title: n.label, icon: <ArrowRight size={16} />, run: () => go(n.path) })),
    { id: 'nav-reminders', group: 'Gehe zu', title: t.nav.reminders, icon: <ArrowRight size={16} />, run: () => go('/reminders') },
    { id: 'nav-backup', group: 'Gehe zu', title: 'Sicherung & Daten', icon: <ArrowRight size={16} />, run: () => go('/settings/backup') },
    { id: 'theme-light', group: 'Darstellung', title: 'Helles Design', icon: <Sun size={16} />, run: () => { void updateSettings({ theme: 'light' }); onClose(); } },
    { id: 'theme-dark', group: 'Darstellung', title: 'Dunkles Design', icon: <Moon size={16} />, run: () => { void updateSettings({ theme: 'dark' }); onClose(); } },
    { id: 'theme-system', group: 'Darstellung', title: 'Design wie System', icon: <Sun size={16} />, run: () => { void updateSettings({ theme: 'system' }); onClose(); } },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [onQuickAdd, onClose]);

  const items: Cmd[] = useMemo(() => {
    const query = debounced.trim();
    const cmdMatches = commands.filter((c) => !query || normalize(c.title).includes(normalize(query)));
    if (!query) return types.length ? [] : cmdMatches;
    const results = searchIndex(docs ?? [], query, types.length ? types : undefined).map<Cmd>((d) => ({ id: `${d.type}:${d.id}`, group: t.searchType[d.type], title: d.title, sub: d.subtitle + (d.archived ? ' · archiviert' : ''), run: () => go(d.path) }));
    return [...results, ...(types.length ? [] : cmdMatches)];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, docs, types, commands]);

  useEffect(() => setSel(0), [debounced, types]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run(); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'Tab') { e.preventDefault(); }
  };
  let lastGroup = '';
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog palette" role="dialog" aria-modal="true" aria-label="Suche und Befehle" onKeyDown={onKey}>
        <div className="row" style={{ paddingLeft: 16 }}>
          <Search size={18} aria-hidden color="var(--text-secondary)" />
          <input ref={inputRef} autoFocus className="palette-input" placeholder="Suchen oder Befehl eingeben …" value={q} onChange={(e) => setQ(e.target.value)} role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[sel] ? `pal-${sel}` : undefined} aria-autocomplete="list" />
        </div>
        <div className="chips" style={{ padding: '8px 14px 0' }} role="group" aria-label="Nach Typ filtern">
          {TYPE_FILTERS.map((ty) => <button key={ty} type="button" className="chip" tabIndex={-1} aria-pressed={types.includes(ty)} onClick={() => setTypes((x) => (x.includes(ty) ? x.filter((y) => y !== ty) : [...x, ty]))}>{t.searchType[ty]}</button>)}
        </div>
        <div ref={listRef} id="palette-list" className="palette-results" role="listbox" aria-label="Ergebnisse">
          {items.length === 0 && <div className="empty-inline">{debounced ? `Keine Ergebnisse für „${debounced}“.` : 'Tippe, um zu suchen.'}</div>}
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? <div className="palette-group" role="presentation">{it.group}</div> : null;
            lastGroup = it.group;
            return (
              <div key={it.id}>
                {head}
                <div id={`pal-${i}`} role="option" aria-selected={i === sel} className="palette-item" onMouseMove={() => setSel(i)} onClick={() => it.run()}>
                  {it.icon}
                  <div className="pi-main">
                    <div className="pi-title"><Highlight text={it.title} query={debounced} /></div>
                    {it.sub && <div className="pi-sub">{it.sub}</div>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="row xs muted hide-mobile" style={{ padding: '8px 14px', borderTop: '1px solid var(--border)' }}>
          <span className="kbd-hint"><kbd>↑</kbd><kbd>↓</kbd> auswählen</span>
          <span className="kbd-hint"><kbd>Enter</kbd> öffnen</span>
          <span className="kbd-hint"><kbd>Esc</kbd> schließen</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
