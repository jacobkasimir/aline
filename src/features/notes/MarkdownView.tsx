import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { attachmentRefs, wikiResolver } from '../../domain/markdown';
import { Dialog } from '../../ui/Dialog';
import { useAttachmentUrls } from './attachmentHooks';
import { openOrCreateByTitle } from '../../db/services/notes';
import { renderMarkdown } from './markdownRender';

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
      tasks: tasks.map((t) => ({ type: 'task' as const, id: t.id, title: t.title, done: t.status === 'done' })),
    };
  }, []);
  return useMemo(() => {
    const notes = data?.notes ?? [];
    const tasks = data?.tasks ?? [];
    return { notes, tasks, ready: !!data, resolve: wikiResolver(notes, tasks) };
  }, [data]);
}

/** Read view of a Markdown note. Links navigate in-app; unresolved links create the note; checkboxes toggle. */
export function MarkdownView({ body, onToggleTask, folderId }: { body: string; onToggleTask: (index: number) => void; folderId: string | null }) {
  const navigate = useNavigate();
  const { resolve } = useLinkTargets();
  const names = useMemo(() => attachmentRefs(body).map((r) => r.name), [body]);
  const urls = useAttachmentUrls(names);
  const html = useMemo(() => renderMarkdown(body, resolve, (n) => urls.get(n) ?? null), [body, resolve, urls]);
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
