import { useEffect, useMemo, useState } from 'react';
import { Dialog } from '../../ui/Dialog';
import { buildIndex, searchIndex, type SearchDoc } from '../../db/services/search';
import type { ItemRef } from '../../db/types';
import { t } from '../../i18n/de';

/** Search-based picker for internal references (stable IDs). */
export function ItemPicker({ open, onClose, onPick, types, exclude }: { open: boolean; onClose: () => void; onPick: (r: ItemRef) => void; types: ItemRef['type'][]; exclude?: ItemRef }) {
  const [docs, setDocs] = useState<SearchDoc[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!open) return;
    setQ('');
    void buildIndex().then(setDocs);
  }, [open]);
  const results = useMemo(() => {
    if (!docs) return [];
    const pool = docs.filter((d) => (types as string[]).includes(d.type) && !(exclude && d.type === exclude.type && d.id === exclude.id));
    return q.trim() ? searchIndex(pool, q, undefined, 20) : pool.slice(0, 30);
  }, [docs, q, types, exclude]);
  return (
    <Dialog open={open} onClose={onClose} title="Eintrag auswählen" initialFocus="input">
      <input className="input" placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Einträge durchsuchen" />
      <ul className="list card card-flush" style={{ maxHeight: 360, overflowY: 'auto' }}>
        {results.length === 0 && <li className="empty-inline">{docs ? 'Keine passenden Einträge.' : 'Lädt …'}</li>}
        {results.map((d) => (
          <li key={`${d.type}:${d.id}`} className="list-row clickable">
            <button type="button" className="row-button" onClick={() => onPick({ type: d.type as ItemRef['type'], id: d.id })}>
              <span className="row-title">{d.title}</span>
              <span className="row-meta"><span className="badge">{t.refType[d.type as ItemRef['type']]}</span>{d.subtitle}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
