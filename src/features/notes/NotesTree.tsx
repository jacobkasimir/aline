/**
 * Notes explorer in the sidebar (like Obsidian's file explorer): folders and notes,
 * always visible on wide screens. Folder open/closed state is per device.
 */
import { useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, FileText, Folder, FolderOpen, Pin, Plus } from 'lucide-react';
import { db } from '../../db/db';
import type { Note, NoteFolder } from '../../db/types';
import { createNote, updateFolder } from '../../db/services/notes';

const byName = (a: { name?: string; title?: string }, b: { name?: string; title?: string }) => (a.name ?? a.title ?? '').localeCompare(b.name ?? b.title ?? '', 'de', { sensitivity: 'base', numeric: true });

export function NotesTree() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const activeId = pathname.startsWith('/notes/') ? decodeURIComponent(pathname.slice(7)) : null;
  const data = useLiveQuery(async () => {
    const [folders, notes] = await Promise.all([db.noteFolders.toArray(), db.notes.toArray()]);
    return { folders: folders.filter((f) => !f.archived), notes: notes.filter((n) => !n.archived) };
  }, []);

  const { childFolders, notesIn } = useMemo(() => {
    const childFolders = new Map<string | null, NoteFolder[]>();
    const notesIn = new Map<string | null, Note[]>();
    const known = new Set((data?.folders ?? []).map((f) => f.id));
    for (const f of data?.folders ?? []) {
      const p = f.parentId && known.has(f.parentId) ? f.parentId : null;
      childFolders.set(p, [...(childFolders.get(p) ?? []), f]);
    }
    for (const n of data?.notes ?? []) {
      const p = n.folderId && known.has(n.folderId) ? n.folderId : null;
      notesIn.set(p, [...(notesIn.get(p) ?? []), n]);
    }
    for (const l of childFolders.values()) l.sort((a, b) => a.order - b.order || byName(a, b));
    for (const l of notesIn.values()) l.sort((a, b) => Number(b.pinned) - Number(a.pinned) || byName({ title: a.title || 'Ohne Titel' }, { title: b.title || 'Ohne Titel' }));
    return { childFolders, notesIn };
  }, [data]);

  const newNote = async (folderId: string | null) => {
    const n = await createNote({ folderId });
    navigate(`/notes/${n.id}`);
  };

  const renderLevel = (parent: string | null, depth: number) => (
    <>
      {(childFolders.get(parent) ?? []).map((f) => {
        const open = !f.collapsed;
        return (
          <li key={f.id}>
            <div className="tree-item tree-folder" style={{ paddingLeft: 6 + depth * 12 }}>
              <button type="button" className="tree-toggle" aria-expanded={open} aria-label={`Ordner ${f.name} ${open ? 'zuklappen' : 'aufklappen'}`} onClick={() => updateFolder(f.id, { collapsed: open })}>
                <ChevronRight size={13} className="tree-chevron" style={{ transform: open ? 'rotate(90deg)' : undefined }} aria-hidden />
                {open ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />}
                <span className="tree-label">{f.name}</span>
              </button>
              <button type="button" className="tree-add" aria-label={`Neue Notiz in ${f.name}`} title="Neue Notiz in diesem Ordner" onClick={() => newNote(f.id)}><Plus size={13} /></button>
            </div>
            {open && <ul className="tree-list">{renderLevel(f.id, depth + 1)}</ul>}
          </li>
        );
      })}
      {(notesIn.get(parent) ?? []).map((n) => (
        <li key={n.id}>
          <Link to={`/notes/${n.id}`} className="tree-item tree-note" aria-current={n.id === activeId ? 'page' : undefined} style={{ paddingLeft: 6 + depth * 12 + 13 }}>
            {n.pinned ? <Pin size={13} aria-hidden /> : <FileText size={13} aria-hidden />}
            <span className="tree-label">{n.title || 'Ohne Titel'}</span>
          </Link>
        </li>
      ))}
    </>
  );

  return (
    <section className="notes-tree" aria-label="Notizen-Explorer">
      <div className="nav-section-label tree-head">
        <Link to="/notes" className="tree-head-link">Notizen</Link>
        <button type="button" className="tree-add" aria-label="Neue Notiz" title="Neue Notiz" onClick={() => newNote(null)}><Plus size={14} /></button>
      </div>
      {data && !data.notes.length && !data.folders.length ? (
        <p className="tree-empty">Noch keine Notizen.</p>
      ) : (
        <ul className="tree-list">{renderLevel(null, 0)}</ul>
      )}
    </section>
  );
}
