import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { Link2, Plus, Trash2, Unlink } from 'lucide-react';
import { addLink, linksOf, refKey, removeLink, resolveRef } from '../../db/services/links';
import type { ItemRef } from '../../db/types';
import { t } from '../../i18n/de';
import { ItemPicker } from './ItemPicker';

/** Shows outgoing links and backlinks for a record; handles missing targets gracefully. */
export function LinksPanel({ self, allowTypes = ['note', 'task', 'habit', 'transaction'] }: { self: ItemRef; allowTypes?: ItemRef['type'][] }) {
  const [picking, setPicking] = useState(false);
  const data = useLiveQuery(async () => {
    const { outgoing, incoming } = await linksOf(self);
    const out = await Promise.all(outgoing.map(async (l) => ({ link: l, r: await resolveRef(l.to) })));
    const inc = await Promise.all(incoming.map(async (l) => ({ link: l, r: await resolveRef(l.from) })));
    return { out, inc };
  }, [refKey(self)]);
  return (
    <div className="stack-sm">
      <div className="row"><Link2 size={16} /><span className="label">Verknüpfungen</span><span className="spacer" /><button type="button" className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}><Plus size={14} /> Verknüpfen</button></div>
      {data && data.out.length === 0 && data.inc.length === 0 && <p className="small muted">Noch keine Verknüpfungen.</p>}
      <ul className="list stack-sm">
        {data?.out.map(({ link, r }) => (
          <li key={link.id} className="row small">
            <span className="badge">{t.refType[r.ref.type]}</span>
            {r.exists ? <Link to={r.path}>{r.title}</Link> : <span className="muted"><Unlink size={12} style={{ display: 'inline' }} /> Eintrag nicht mehr vorhanden</span>}
            {r.archived && <span className="badge">{t.common.archived}</span>}
            <span className="spacer" />
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Verknüpfung entfernen" onClick={() => removeLink(link.id)}><Trash2 size={14} /></button>
          </li>
        ))}
        {data?.inc.map(({ link, r }) => (
          <li key={link.id} className="row small">
            <span className="badge badge-accent">Rückverweis</span>
            <span className="badge">{t.refType[r.ref.type]}</span>
            {r.exists ? <Link to={r.path}>{r.title}</Link> : <span className="muted">Eintrag nicht mehr vorhanden</span>}
          </li>
        ))}
      </ul>
      <ItemPicker open={picking} types={allowTypes} onClose={() => setPicking(false)} onPick={async (ref) => { setPicking(false); await addLink(self, ref); }} exclude={self} />
    </div>
  );
}

