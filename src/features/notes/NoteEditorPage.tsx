import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, ArrowDownWideNarrow, Download, FileStack, History, ListChecks, ListTree, Pin, Share, Star, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import type { Note, NoteProperties } from '../../db/types';
import { cascadeRename, deleteNote, refreshLinksForTitle, restoreDeletedNote, restoreRevision, saveAsTemplate, saveNote, updateNoteMeta } from '../../db/services/notes';
import { noteToMarkdownFile } from '../../db/services/vault';
import { moveCheckedToBottom, setAllTasks, taskCheckboxOffsets, toggleTaskCheckbox, safeFileName } from '../../domain/markdown';
import { findHeading, noteHeadings, type NoteHeading } from '../../domain/noteStructure';
import { useSettings } from '../../app/context';
import { markDirty, registerFlusher } from '../../app/pendingSaves';
import { Callout, EmptyState, Loading, Segmented } from '../../ui/Basics';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { PromptDialog } from '../../ui/PromptDialog';
import { TagInput } from '../../ui/inputs';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { downloadFile } from '../settings/storage';
import { folderPath } from './folders';
import { LinksPanel } from '../shared/LinksPanel';
import { RemindersInline } from '../shared/RemindersInline';
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor';
import { UnlinkedMentions } from './UnlinkedMentions';
import { NoteColorDot, noteColorMenu } from './NoteColor';
import { noteColorLabel } from '../../domain/noteColors';
import { MarkdownView, useLinkTargets } from './MarkdownView';
import { PropertiesEditor } from './PropertiesEditor';
import { SHARE_MESSAGES, shareNote } from './share';
import './notes.css';
import { isStorageFull } from '../../app/saveErrors';

type Mode = 'edit' | 'read';
interface Snapshot { title: string; body: string; properties: NoteProperties }

/** Saving is silent, as in Apple Notes: shortly after typing stops, and at once on blur, ⌘S, leaving the page or hiding the app. */
const AUTOSAVE_MS = 400;
/** Per-device view preference. (New key: the live preview editor is the default for everyone.) */
const MODE_KEY = 'aline.noteView';

function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'read' ? 'read' : 'edit';
  } catch {
    return 'edit';
  }
}

export default function NoteEditorPage() {
  const { id = '' } = useParams();
  const note = useLiveQuery(() => db.notes.get(id).then((n) => n ?? null), [id]);
  if (note === undefined) return <Loading />;
  if (note === null) return <div className="page"><EmptyState title="Notiz nicht gefunden">Sie wurde vielleicht gelöscht oder ist in einem anderen Browser gespeichert.</EmptyState><div className="row" style={{ justifyContent: 'center' }}><Link to="/notes" className="btn">Zu den Notizen</Link></div></div>;
  return <Editor key={note.id} initial={note} />;
}

function Editor({ initial }: { initial: Note }) {
  const s = useSettings();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const [doc, setDoc] = useState<Snapshot>({ title: initial.title, body: initial.body, properties: initial.properties ?? {} });
  const [mode, setModeState] = useState<Mode>(initial.body.trim() ? storedMode() : 'edit');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Note | null>(null);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showProps, setShowProps] = useState(Object.keys(initial.properties ?? {}).length > 0);
  const baseRev = useRef(initial.rev);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  /** The save in progress; saves run one after another so each uses the revision of the previous one. */
  const inflight = useRef<Promise<void> | null>(null);
  /** A conflict is waiting for the user's decision: no automatic saves until then. */
  const inConflict = useRef(false);
  const latest = useRef(doc);
  latest.current = doc;
  const token = useRef({});
  const titleAtFocus = useRef(initial.title);
  const targets = useLinkTargets();
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const { hash } = useLocation();

  const live = useLiveQuery(() => db.notes.get(initial.id), [initial.id]);
  const folders = useLiveQuery(() => db.noteFolders.toArray(), []) ?? [];
  const meta = live ?? initial;

  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch { /* per-viewer convenience only */ }
  };

  // Another tab, a renamed link target or a sync saved a newer revision while we have no local changes: adopt it.
  useEffect(() => {
    if (!live || live.rev === baseRev.current) return;
    if (!dirty.current && !inflight.current) {
      baseRev.current = live.rev;
      setDoc({ title: live.title, body: live.body, properties: live.properties ?? {} });
    }
  }, [live]);

  const save = useCallback(async (forceSave = false): Promise<void> => {
    window.clearTimeout(timer.current);
    while (inflight.current) await inflight.current;
    if (!forceSave && (!dirty.current || inConflict.current)) return;
    const snapshot = latest.current;
    const run = (async () => {
      try {
        const res = await saveNote(initial.id, baseRev.current, { title: snapshot.title, body: snapshot.body, properties: snapshot.properties }, { force: forceSave });
        if (res.ok) {
          baseRev.current = res.rev;
          if (latest.current === snapshot) {
            dirty.current = false;
            markDirty(token.current, false);
          } else {
            timer.current = window.setTimeout(() => void save(), AUTOSAVE_MS);
          }
          inConflict.current = false;
          setConflict(null);
          setErrorMsg(null);
        } else if (res.reason === 'conflict') {
          inConflict.current = true;
          setConflict(res.current);
        } else {
          setErrorMsg('Die Notiz existiert nicht mehr.');
        }
      } catch (e) {
        setErrorMsg(isStorageFull(e) ? 'Der Speicher ist voll. Deine Änderungen sind nur noch in diesem Fenster vorhanden — exportiere eine Sicherung oder schaffe Platz.' : `Speichern fehlgeschlagen: ${(e as Error).message}. Deine Änderungen sind noch in diesem Fenster.`);
      }
    })();
    inflight.current = run;
    try {
      await run;
    } finally {
      inflight.current = null;
    }
  }, [initial.id]);

  useEffect(() => registerFlusher(() => save()), [save]);
  useEffect(() => () => {
    if (dirty.current) void save();
    markDirty(token.current, false);
  }, [save]);
  // ⌘S / Ctrl+S anywhere on the page: save now instead of the browser's "Save page" dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  const change = (next: Snapshot) => {
    setDoc(next);
    latest.current = next;
    dirty.current = true;
    markDirty(token.current, true);
    if (!inConflict.current) {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(), AUTOSAVE_MS);
    }
  };
  const candidates = useMemo(() => [...targets.notes, ...targets.tasks], [targets]);

  /** Title committed (blur): like renaming a file in Obsidian, links in other notes follow. */
  const commitTitle = async () => {
    const before = titleAtFocus.current;
    const after = latest.current.title;
    if (before.trim() === after.trim()) return;
    await save();
    const changed = await cascadeRename(before, after, { type: 'note', id: initial.id });
    await refreshLinksForTitle(after);
    titleAtFocus.current = after;
    if (changed) toast(`${changed} ${changed === 1 ? 'Link wurde' : 'Links wurden'} auf den neuen Titel angepasst.`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      setMode(mode === 'edit' ? 'read' : 'edit');
    }
  };

  const path = folderPath(folders, meta.folderId);

  /** Outline and `[[Note#Heading]]`: jump to a heading in either view. */
  const goToHeading = useCallback((h: NoteHeading) => {
    if (mode === 'edit') editorRef.current?.goToHeading(h.text);
    else document.getElementById(h.slug)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [mode]);
  const headings = useMemo(() => noteHeadings(doc.body), [doc.body]);

  // Opened through a link to a heading (`/notes/id#Heading`): scroll there once the note is shown.
  useEffect(() => {
    if (!hash) return;
    let wanted = hash.slice(1);
    try { wanted = decodeURIComponent(wanted); } catch { /* keep as is */ }
    const h = findHeading(latest.current.body, wanted);
    if (!h) return;
    const id = window.setTimeout(() => goToHeading(h), 60);
    return () => window.clearTimeout(id);
  }, [hash, goToHeading]);

  const share = async () => {
    const msg = SHARE_MESSAGES[await shareNote(latest.current)];
    if (msg) toast(msg);
  };

  /** Body-wide checklist actions (Apple Notes: "Erledigte nach unten", "Alle abhaken"). */
  const rewriteBody = (fn: (body: string) => string, done: string, unchanged: string) => {
    const body = fn(latest.current.body);
    if (body === latest.current.body) return toast(unchanged);
    const before = latest.current.body;
    change({ ...latest.current, body });
    toast(done, { undo: () => change({ ...latest.current, body: before }) });
  };
  const tasks = taskCheckboxOffsets(doc.body);

  const exportMd = async () => {
    const file = noteToMarkdownFile({ ...meta, ...latest.current });
    downloadFile(`${safeFileName(latest.current.title)}.md`, file, 'text/markdown');
  };

  return (
    <div className="page page-narrow" onKeyDown={onKeyDown} onBlur={() => { if (dirty.current) void save(); }}>
      <div className="row-wrap" style={{ marginBottom: 12 }}>
        <nav className="breadcrumbs note-crumbs" aria-label="Pfad" style={{ flex: 1, minWidth: 0 }}>
          <Link to="/notes">{t.nav.notes}</Link>
          {path.map((f) => <span key={f.id} className="row" style={{ gap: 4 }}>›<Link to={`/notes?folder=${f.id}`}>{f.name}</Link></span>)}
        </nav>
        <Segmented label="Ansicht" value={mode} onChange={setMode} options={[{ value: 'edit', label: 'Bearbeiten' }, { value: 'read', label: 'Lesen' }]} />
        {headings.length > 0 && (
          <Menu label="Gliederung" trigger={<><ListTree size={15} /><span className="sr-only">Gliederung</span></>} items={[
            { heading: 'Gliederung' },
            ...headings.map((h) => ({ label: `${'\u2003'.repeat(Math.max(0, h.level - Math.min(...headings.map((x) => x.level))))}${h.text}`, onSelect: () => goToHeading(h) })),
          ]} />
        )}
        <Menu label="Farbe" trigger={<><NoteColorDot color={meta.color} className="note-dot-lg" /><span className="sr-only">Farbe: {noteColorLabel(meta.color)}</span></>} items={noteColorMenu(meta)} />
        <button type="button" className="icon-btn" aria-pressed={meta.pinned} aria-label={meta.pinned ? 'Nicht mehr anheften' : 'Anheften'} onClick={() => updateNoteMeta(meta.id, { pinned: !meta.pinned })}><Pin size={17} fill={meta.pinned ? 'currentColor' : 'none'} /></button>
        <button type="button" className="icon-btn" aria-label="Teilen" title="Teilen" onClick={() => void share()}><Share size={17} /></button>
        <button type="button" className="icon-btn" aria-pressed={meta.favorite} aria-label={meta.favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten'} onClick={() => updateNoteMeta(meta.id, { favorite: !meta.favorite })}><Star size={17} fill={meta.favorite ? 'currentColor' : 'none'} /></button>
        <Menu label="Notizaktionen" items={[
          { label: showProps ? 'Eigenschaften ausblenden' : 'Eigenschaften anzeigen', onSelect: () => setShowProps((x) => !x) },
          { label: 'Als Vorlage speichern …', icon: <FileStack size={15} />, onSelect: () => setTemplateName(doc.title || 'Vorlage') },
          { label: 'Teilen …', icon: <Share size={15} />, onSelect: () => void share() },
          { label: 'Als .md-Datei exportieren', icon: <Download size={15} />, onSelect: exportMd },
          ...(tasks.length ? [
            { heading: 'Checklisten' },
            { label: 'Erledigte nach unten', icon: <ArrowDownWideNarrow size={15} />, disabled: !tasks.some((x) => x.checked), onSelect: () => rewriteBody(moveCheckedToBottom, 'Erledigte Einträge nach unten verschoben', 'Die erledigten Einträge stehen schon unten.') },
            { label: 'Alle abhaken', icon: <ListChecks size={15} />, disabled: tasks.every((x) => x.checked), onSelect: () => rewriteBody((b) => setAllTasks(b, true), 'Alle Einträge abgehakt', 'Alle Einträge sind schon abgehakt.') },
            { label: 'Alle Häkchen entfernen', disabled: !tasks.some((x) => x.checked), onSelect: () => rewriteBody((b) => setAllTasks(b, false), 'Alle Häkchen entfernt', 'Es ist nichts abgehakt.') },
            { separator: true as const },
          ] : []),
          { label: 'Frühere Versionen …', icon: <History size={15} />, onSelect: () => setHistoryOpen(true) },
          { heading: 'Ordner' },
          { label: 'Ohne Ordner', disabled: meta.folderId === null, onSelect: () => updateNoteMeta(meta.id, { folderId: null }) },
          ...folders.filter((f) => !f.archived).map((f) => ({ label: folderPath(folders, f.id).map((x) => x.name).join(' › '), disabled: meta.folderId === f.id, onSelect: () => updateNoteMeta(meta.id, { folderId: f.id }) })),
          { separator: true },
          { label: meta.archived ? t.common.unarchive : t.common.archive, icon: <Archive size={15} />, onSelect: () => updateNoteMeta(meta.id, { archived: !meta.archived }) },
          { label: t.common.delete, icon: <Trash2 size={15} />, danger: true, onSelect: async () => {
            if (!(await confirm({ title: 'Notiz löschen?', body: 'Die Notiz, ihre gespeicherten Versionen und Bilder, die nur sie verwendet, werden gelöscht. Links auf sie bleiben als „nicht vorhanden“ stehen.', confirmLabel: 'Löschen', danger: true }))) return;
            dirty.current = false;
            markDirty(token.current, false);
            window.clearTimeout(timer.current);
            const old = await deleteNote(meta.id);
            navigate('/notes');
            if (old) toast('Notiz gelöscht', { undo: () => restoreDeletedNote(old) });
          } },
        ]} />
      </div>

      {errorMsg && <div style={{ marginBottom: 12 }}><Callout kind="error">{errorMsg} <button className="btn btn-sm" onClick={() => save(false)}>Erneut versuchen</button></Callout></div>}
      {conflict && (
        <div style={{ marginBottom: 12 }}>
          <Callout kind="warn">
            <strong>Diese Notiz wurde an anderer Stelle geändert</strong> (z. B. in einem anderen Tab). Deine Änderungen wurden noch nicht gespeichert.
            <div className="row-wrap" style={{ marginTop: 8 }}>
              <button className="btn btn-sm" onClick={async () => { await save(true); toast('Deine Version wurde gespeichert. Die andere ist unter „Frühere Versionen“ abrufbar.'); }}>Meine Version behalten</button>
              <button className="btn btn-sm" onClick={() => { baseRev.current = conflict.rev; dirty.current = false; inConflict.current = false; markDirty(token.current, false); setDoc({ title: conflict.title, body: conflict.body, properties: conflict.properties ?? {} }); setConflict(null); }}>Andere Version laden (meine verwerfen)</button>
            </div>
          </Callout>
        </div>
      )}
      {meta.archived && <div style={{ marginBottom: 12 }}><Callout>Diese Notiz ist archiviert.</Callout></div>}

      <label htmlFor="note-title" className="sr-only">Titel</label>
      <input id="note-title" className="input-bare input-title" placeholder="Ohne Titel" value={doc.title} maxLength={500}
        onFocus={() => { titleAtFocus.current = latest.current.title; }}
        onChange={(e) => change({ ...latest.current, title: e.target.value })}
        onBlur={() => void commitTitle()}
        onKeyDown={(e) => {
          // Enter (or ↓ at the end) continues in the note body, as in Obsidian.
          const atEnd = e.currentTarget.selectionStart === e.currentTarget.value.length;
          if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || (e.key === 'ArrowDown' && atEnd)) {
            e.preventDefault();
            document.querySelector<HTMLElement>('.md-cm .cm-content')?.focus();
          }
        }}
        enterKeyHint="next"
        autoFocus={!initial.title} />
      <div className="row-wrap small muted" style={{ margin: '8px 0 16px' }}>
        <span>Bearbeitet {new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(meta.updatedAt)}</span>
      </div>
      <div style={{ marginBottom: 12 }}><TagInput value={meta.tags} onChange={(tags) => updateNoteMeta(meta.id, { tags })} id="note-tags" /></div>
      {showProps
        ? <div style={{ marginBottom: 16 }}><PropertiesEditor value={doc.properties} onChange={(properties) => change({ ...latest.current, properties })} /></div>
        : <button type="button" className="btn btn-sm btn-ghost" style={{ marginBottom: 12 }} onClick={() => setShowProps(true)}>+ Eigenschaften</button>}

      {mode === 'edit'
        ? <MarkdownEditor ref={editorRef} value={doc.body} onChange={(body) => change({ ...latest.current, body })} candidates={candidates} resolve={targets.resolve} selfId={initial.id} folderId={meta.folderId} autoFocus={!!initial.title && !initial.body} />
        : <MarkdownView body={doc.body} folderId={meta.folderId} selfId={initial.id} onToggleTask={(i) => change({ ...latest.current, body: toggleTaskCheckbox(latest.current.body, i) })} />}

      <div className="grid-2" style={{ marginTop: 40 }}>
        <section className="card"><LinksPanel self={{ type: 'note', id: meta.id }} /><UnlinkedMentions noteId={meta.id} title={doc.title} /></section>
        <section className="card"><RemindersInline sourceType="note" sourceId={meta.id} title={doc.title || 'Notiz'} /></section>
      </div>

      <PromptDialog open={templateName !== null} title="Als Vorlage speichern" label="Name der Vorlage" initial={templateName ?? ''} confirmLabel="Vorlage speichern" onClose={() => setTemplateName(null)} onSubmit={async (name) => { await saveAsTemplate(name, doc.title, doc.body, doc.properties); toast('Vorlage gespeichert. {{date}}, {{time}} und {{title}} werden beim Anlegen ersetzt.'); }} />
      <RevisionsDialog open={historyOpen} noteId={meta.id} onClose={() => setHistoryOpen(false)} locale={s.locale} onRestore={async (revId) => {
        if (dirty.current) await save();
        const res = await restoreRevision(meta.id, revId, baseRev.current);
        if (res.ok) { baseRev.current = res.rev; const n = await db.notes.get(meta.id); if (n) setDoc({ title: n.title, body: n.body, properties: n.properties ?? {} }); toast('Version wiederhergestellt'); }
        else toast('Wiederherstellen nicht möglich – die Notiz wurde zwischenzeitlich geändert.', { kind: 'error' });
        setHistoryOpen(false);
      }} />
    </div>
  );
}

function RevisionsDialog({ open, noteId, onClose, onRestore, locale }: { open: boolean; noteId: string; onClose: () => void; onRestore: (id: string) => void; locale: string }) {
  const revs = useLiveQuery(() => (open ? db.noteRevisions.where('noteId').equals(noteId).reverse().sortBy('savedAt') : []), [open, noteId]) ?? [];
  return (
    <Dialog open={open} onClose={onClose} title="Frühere Versionen">
      <p className="small muted">Aline speichert beim Bearbeiten etwa alle zehn Minuten eine Version in diesem Browser (max. 20). Das ist eine Hilfe gegen versehentliche Änderungen — keine unabhängige Sicherung.</p>
      {revs.length === 0 ? <p className="muted">Noch keine früheren Versionen.</p> : (
        <ul className="list card card-flush">
          {revs.map((r) => (
            <li key={r.id} className="list-row">
              <div className="row-main"><span className="row-title">{r.title || 'Ohne Titel'}</span><span className="row-meta">{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(r.savedAt)}{r.reason === 'conflict' ? ' · vor Konfliktlösung' : r.reason === 'migration' ? ' · Stand vor der Umstellung auf Markdown' : ''}</span></div>
              <button className="btn btn-sm" onClick={() => onRestore(r.id)}>Wiederherstellen</button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
