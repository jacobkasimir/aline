import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { attachmentRefs, isImageFileName, wikiResolver } from '../../domain/markdown';
import { findHeading } from '../../domain/noteStructure';
import { Dialog } from '../../ui/Dialog';
import { useAttachmentUrls } from './attachmentHooks';
import { openOrCreateByTitle } from '../../db/services/notes';
import { renderMarkdown, type EmbedNote } from './markdownRender';

export interface LinkCandidate {
  type: 'note' | 'task';
  id: string;
  title: string;
  done?: boolean;
}

/** Notes and tasks that `[[…]]` can point to, plus a resolver (live). */
export function useLinkTargets() {
  const data = useLiveQuery(async () => {
    const [notes, tasks] = await Promise.all([db.notes.toArray(), db.tasks.toArray()]);
    return {
      notes: notes.map((n) => ({ type: 'note' as const, id: n.id, title: n.title || 'Ohne Titel' })),
      bodies: new Map(notes.map((n) => [n.id, n.body])),
      tasks: tasks.map((t) => ({ type: 'task' as const, id: t.id, title: t.title, done: t.status === 'done' })),
    };
  }, []);
  return useMemo(() => {
    const notes = data?.notes ?? [];
    const tasks = data?.tasks ?? [];
    const bodies = data?.bodies ?? new Map<string, string>();
    const resolve = wikiResolver(notes, tasks);
    /** `![[Note]]`: the note with that title (tasks are not embedded). */
    const embedNote: EmbedNote = (title) => {
      const hit = resolve({ target: title, title });
      if (hit?.type !== 'note') return null;
      const n = notes.find((x) => x.id === hit.id);
      return n ? { id: n.id, title: n.title, body: bodies.get(n.id) ?? '' } : null;
    };
    return { notes, tasks, ready: !!data, resolve, embedNote };
  }, [data]);
}

/** Read view of a Markdown note. Links navigate in-app; unresolved links create the note; checkboxes toggle. */
export function MarkdownView({ body, onToggleTask, folderId, selfId }: { body: string; onToggleTask: (index: number) => void; folderId: string | null; selfId?: string }) {
  const navigate = useNavigate();
  const { resolve, embedNote } = useLinkTargets();
  // Pictures of this note and of the notes it embeds.
  const names = useMemo(() => {
    const embedded = [...body.matchAll(/!\[\[([^\]\n|#]+)/g)].map((m) => m[1]!).filter((t) => !isImageFileName(t));
    const bodies = [body, ...embedded.map((t) => embedNote(t)?.body ?? '')];
    return [...new Set(bodies.flatMap((b) => attachmentRefs(b).map((r) => r.name)))];
  }, [body, embedNote]);
  const urls = useAttachmentUrls(names);
  const html = useMemo(() => renderMarkdown(body, resolve, (n) => urls.get(n) ?? null, embedNote, selfId), [body, resolve, urls, embedNote, selfId]);
  const [zoom, setZoom] = useState<{ src: string; name: string } | null>(null);

  const onClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    const img = el.closest('img[data-attachment]') as HTMLImageElement | null;
    if (img?.src) {
      setZoom({ src: img.src, name: img.dataset.attachment ?? '' });
      return;
    }
    const box = el.closest('input[data-task]') as HTMLInputElement | null;
    if (box) {
      e.preventDefault();
      onToggleTask(Number(box.dataset.task));
      return;
    }
    const a = el.closest('a') as HTMLAnchorElement | null;
    if (!a) return;
    if (a.dataset.heading !== undefined) {
      // `[[#Heading]]`: scroll within this note.
      e.preventDefault();
      const h = findHeading(body, a.dataset.heading);
      if (h) document.getElementById(h.slug)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (a.dataset.create) {
      e.preventDefault();
      const n = await openOrCreateByTitle(a.dataset.create, folderId);
      navigate(`/notes/${n.id}`);
    } else if (a.dataset.internal) {
      e.preventDefault();
      navigate(a.getAttribute('href')!);
    }
  };

  if (!body.trim()) return <p className="muted md-empty">Noch kein Inhalt. Wechsle zu „Bearbeiten“, um zu schreiben.</p>;
  // Sanitised by DOMPurify in renderMarkdown.
  return (
    <>
      <div className="md-view" onClick={onClick} onKeyDown={(e) => {
        const img = (e.target as HTMLElement).closest('img[data-attachment]') as HTMLImageElement | null;
        if (img?.src && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          setZoom({ src: img.src, name: img.dataset.attachment ?? '' });
        }
      }} dangerouslySetInnerHTML={{ __html: html }} />
      {zoom && (
        <Dialog open onClose={() => setZoom(null)} title={zoom.name} size="wide" className="note-image-dialog">
          <img src={zoom.src} alt={zoom.name} className="note-image-full" />
        </Dialog>
      )}
    </>
  );
}
