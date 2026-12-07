/**
 * Obsidian's "unlinked mentions": other notes that name this note's title in plain text but do
 * not link to it yet. One click turns the mention into a `[[link]]`.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { db } from '../../db/db';
import { saveNote } from '../../db/services/notes';
import { findUnlinkedMention, linkFirstMention, linksToTitle, mentionContext, MIN_MENTION_LENGTH } from '../../domain/noteStructure';
import { useToast } from '../../ui/Toast';

export function UnlinkedMentions({ noteId, title }: { noteId: string; title: string }) {
  const toast = useToast();
  const t = title.trim();
  const mentions = useLiveQuery(async () => {
    if (t.length < MIN_MENTION_LENGTH) return [];
    const notes = await db.notes.filter((n) => n.id !== noteId && !n.archived).toArray();
    return notes.flatMap((n) => {
      if (linksToTitle(n.body, t)) return [];
      const hit = findUnlinkedMention(n.body, t);
      return hit ? [{ id: n.id, title: n.title || 'Ohne Titel', rev: n.rev, context: mentionContext(n.body, hit) }] : [];
    }).slice(0, 20);
  }, [noteId, t]);

  if (!mentions?.length) return null;

  const link = async (m: { id: string; rev: number }) => {
    const n = await db.notes.get(m.id);
    const body = n ? linkFirstMention(n.body, t) : null;
    if (!n || body === null) return;
    const res = await saveNote(n.id, n.rev, { body });
    toast(res.ok ? `In „${n.title || 'Ohne Titel'}“ verlinkt` : 'Die Notiz wurde gerade geändert – bitte noch einmal versuchen.', res.ok ? undefined : { kind: 'error' });
  };

  return (
    <details className="unlinked">
      <summary>Nicht verlinkte Erwähnungen <span className="badge">{mentions.length}</span></summary>
      <p className="small muted">Diese Notizen nennen „{t}“, verlinken aber nicht hierher.</p>
      <ul className="list-plain unlinked-list">
        {mentions.map((m) => (
          <li key={m.id}>
            <div className="unlinked-main">
              <Link to={`/notes/${m.id}`} className="unlinked-title">{m.title}</Link>
              <span className="small muted unlinked-context">{m.context}</span>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void link(m)}>Verlinken</button>
          </li>
        ))}
      </ul>
    </details>
  );
}
