/** Rows (list view) and cards (gallery view) of the notes overview, with their actions. */
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, ImageIcon, Palette, Pin, PinOff, Share, Star, Trash2 } from 'lucide-react';
import type { Note, NoteFolder } from '../../db/types';
import { deleteNote, restoreDeletedNote, updateNoteMeta } from '../../db/services/notes';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { useAttachmentUrl } from './attachmentHooks';
import { folderPath } from './folders';
import { notePreview, noteThumbnail, relativeNoteDate } from './noteList';
import { SHARE_MESSAGES, shareNote } from './share';
import { SwipeRow } from './SwipeRow';
import { NoteColorDialog, NoteColorDot } from './NoteColor';
import { noteColorLabel } from '../../domain/noteColors';

export function useNoteActions() {
  const toast = useToast();
  const [coloring, setColoring] = useState<Note | null>(null);
  const togglePin = useCallback(async (n: Note) => {
    await updateNoteMeta(n.id, { pinned: !n.pinned });
    toast(n.pinned ? 'Notiz gelöst' : 'Notiz angeheftet', { undo: () => updateNoteMeta(n.id, { pinned: n.pinned }) });
  }, [toast]);
  const remove = useCallback(async (n: Note) => {
    const deleted = await deleteNote(n.id);
    if (deleted) toast(`„${n.title || 'Ohne Titel'}“ gelöscht`, { undo: () => restoreDeletedNote(deleted) });
  }, [toast]);
  const share = useCallback(async (n: Note) => {
    const msg = SHARE_MESSAGES[await shareNote(n)];
    if (msg) toast(msg);
  }, [toast]);
  const menu = useCallback((n: Note): MenuEntry[] => [
    { label: n.pinned ? 'Lösen' : 'Anheften', icon: n.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => void togglePin(n) },
    { label: n.favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten', icon: <Star size={15} />, onSelect: () => void updateNoteMeta(n.id, { favorite: !n.favorite }) },
    { label: n.color ? `Farbe: ${noteColorLabel(n.color)} …` : 'Farbe …', icon: n.color ? <NoteColorDot color={n.color} /> : <Palette size={15} />, onSelect: () => setColoring(n) },
    { label: 'Teilen …', icon: <Share size={15} />, onSelect: () => void share(n) },
    { label: n.archived ? t.common.unarchive : t.common.archive, icon: <Archive size={15} />, onSelect: () => void updateNoteMeta(n.id, { archived: !n.archived }) },
    { separator: true },
    { label: t.common.delete, icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove(n) },
  ], [togglePin, share, remove]);
  const dialogs = coloring ? <NoteColorDialog note={coloring} onClose={() => setColoring(null)} /> : null;
  return { togglePin, remove, share, menu, dialogs };
}

function Thumb({ name, className }: { name: string | null; className: string }) {
  const url = useAttachmentUrl(name);
  if (!name) return null;
  return url ? <img src={url} alt="" className={className} loading="lazy" /> : <span className={`${className} note-thumb-missing`} aria-hidden><ImageIcon size={16} /></span>;
}

interface ItemProps {
  note: Note;
  folders: NoteFolder[];
  showFolder: boolean;
  now: Date;
  locale: string;
  actions: ReturnType<typeof useNoteActions>;
}

export function NoteRow({ note: n, folders, showFolder, now, locale, actions }: ItemProps) {
  const title = n.title || 'Ohne Titel';
  const preview = notePreview(n);
  const fp = showFolder ? folderPath(folders, n.folderId) : [];
  return (
    <SwipeRow
      color={n.color}
      start={{ label: n.pinned ? 'Lösen' : 'Anheften', icon: n.pinned ? <PinOff size={18} /> : <Pin size={18} />, run: () => void actions.togglePin(n), tone: 'accent' }}
      end={{ label: t.common.delete, icon: <Trash2 size={18} />, run: () => void actions.remove(n), tone: 'danger' }}
    >
      <Link to={`/notes/${n.id}`} className="note-row-link">
        <span className="note-row-text">
          <span className="note-row-title">
            {n.color && <span className="sr-only">{noteColorLabel(n.color)}: </span>}
            {n.favorite && <Star size={12} className="note-row-flag" aria-label="Favorit" />}
            {title}
          </span>
          <span className="note-row-sub">
            <span className="note-row-date">{relativeNoteDate(n.updatedAt, now, locale)}</span>
            <span className="note-row-preview">{preview || 'Kein weiterer Text'}</span>
          </span>
          {(fp.length > 0 || n.tags.length > 0) && (
            <span className="note-row-meta">
              {fp.length > 0 && <span>{fp.map((f) => f.name).join(' › ')}</span>}
              {n.tags.map((tag) => <span key={tag} className="note-tag">#{tag}</span>)}
            </span>
          )}
        </span>
        <Thumb name={noteThumbnail(n)} className="note-thumb" />
      </Link>
      <span className="note-row-menu">
        <Menu size="sm" label={`Aktionen für ${title}`} items={actions.menu(n)} />
      </span>
    </SwipeRow>
  );
}

export function NoteCard({ note: n, now, locale, actions }: ItemProps) {
  const title = n.title || 'Ohne Titel';
  const thumb = noteThumbnail(n);
  return (
    <li className="note-card" data-color={n.color}>
      <Link to={`/notes/${n.id}`} className="note-card-link">
        <span className="note-card-preview" aria-hidden={!thumb}>
          {thumb ? <Thumb name={thumb} className="note-card-img" /> : <span className="note-card-text">{notePreview(n, 320) || 'Kein weiterer Text'}</span>}
        </span>
        <span className="note-card-title">
          {n.color && <NoteColorDot color={n.color} className="note-card-dot" />}
          {n.color && <span className="sr-only">{noteColorLabel(n.color)}: </span>}
          {n.pinned && <Pin size={12} className="note-row-flag" aria-label="Angeheftet" />}
          {title}
        </span>
        <span className="note-card-date">{relativeNoteDate(n.updatedAt, now, locale)}</span>
        {n.tags.length > 0 && <span className="note-card-tags">{n.tags.slice(0, 3).map((tag) => <span key={tag} className="note-tag">#{tag}</span>)}</span>}
      </Link>
      <span className="note-card-menu">
        <Menu size="sm" label={`Aktionen für ${title}`} items={actions.menu(n)} />
      </span>
    </li>
  );
}
