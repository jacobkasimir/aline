/**
 * A note as a dialog over the current page (route `/notes/:id`, see App.tsx).
 *
 * Text is not saved while typing: it is stored when the note closes – by the close button, Escape,
 * a click beside it, or by following a link – and on „Speichern“ / ⌘S. Leaving the app (reload,
 * closing the tab, switching apps) counts as closing, because the browser may never return.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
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
import { Callout, EmptyState, SaveIndicator, Segmented } from '../../ui/Basics';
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
/** What „Speichern“ stores. `tags` stays undefined until they are edited here. */
interface Snapshot { title: string; body: string; properties: NoteProperties; tags?: string[] }
type SaveOutcome = 'saved' | 'conflict' | 'failed';

const toSnapshot = (n: Note): Snapshot => ({ title: n.title, body: n.body, properties: n.properties ?? {} });

/** Escape first closes the editor's own suggestions or search bar. */
const editorUsesEscape = (target: HTMLElement) => !!target.closest('.cm-editor')?.querySelector('.cm-tooltip-autocomplete, .cm-search');

/** Per-device view preference. (New key: the live preview editor is the default for everyone.) */
const MODE_KEY = 'aline.noteView';

function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'read' ? 'read' : 'edit';
  } catch {
    return 'edit';
  }
}

export default function NoteDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const note = useLiveQuery(() => db.notes.get(id).then((n) => n ?? null), [id]);
  // Keeps the editor (and its unsaved text) if the note is deleted elsewhere while it is open.
  const opened = useRef<Note | null>(null);
  if (note) opened.current ??= note;
  if (opened.current) return <Editor initial={opened.current} onClose={onClose} />;
  if (note === undefined) return null;
  return <Dialog open onClose={onClose} title="Notiz"><EmptyState title="Notiz nicht gefunden" action={<button type="button" className="btn" onClick={onClose}>{t.common.close}</button>}>Sie wurde vielleicht gelöscht oder ist in einem anderen Browser gespeichert.</EmptyState></Dialog>;
}

function Editor({ initial, onClose }: { initial: Note; onClose: () => void }) {
  const s = useSettings();
  const confirm = useConfirm();
  const toast = useToast();
  const [doc, setDoc] = useState<Snapshot>(() => toSnapshot(initial));
  const [mode, setModeState] = useState<Mode>(initial.body.trim() ? storedMode() : 'edit');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Note | null>(null);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showProps, setShowProps] = useState(Object.keys(initial.properties ?? {}).length > 0);
  const baseRev = useRef(initial.rev);
  const dirty = useRef(false);
  /** Footer status; null until the first change. */
  const [status, setStatus] = useState<'unsaved' | 'saved' | null>(null);
  const closing = useRef(false);
  /** The save in progress; saves run one after another so each uses the revision of the previous one. */
  const inflight = useRef<Promise<void> | null>(null);
  /** A conflict is waiting for the user's decision: nothing is saved until then. */
  const inConflict = useRef(false);
  const latest = useRef(doc);
  latest.current = doc;
  const token = useRef({});
  /** The stored title: links in other notes follow when a save changes it. */
  const savedTitle = useRef(initial.title);
  /** Where the caret starts: the title of a new note, else its empty text; existing notes open without a keyboard. */
  const [initialFocus] = useState(() => (!initial.title ? '#note-title' : !initial.body ? '.cm-content' : undefined));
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

  const setDirty = useCallback((isDirty: boolean) => {
    dirty.current = isDirty;
    markDirty(token.current, isDirty);
  }, []);

  /** Shows a stored state of the note in place of the current text. */
  const adopt = useCallback((n: Note) => {
    baseRev.current = n.rev;
    savedTitle.current = n.title;
    latest.current = toSnapshot(n);
    setDoc(latest.current);
  }, []);

  // Another tab, a renamed link target or a sync saved a newer revision while we have no local changes: adopt it.
  useEffect(() => {
    if (live && live.rev !== baseRev.current && !dirty.current && !inflight.current) adopt(live);
  }, [live, adopt]);

  const save = useCallback(async (force = false): Promise<SaveOutcome> => {
    while (inflight.current) await inflight.current;
    if (!force && !dirty.current) return 'saved';
    if (!force && inConflict.current) return 'conflict';
    const snapshot = latest.current;
    let outcome: SaveOutcome = 'failed';
    const run = (async () => {
      try {
        const res = await saveNote(initial.id, baseRev.current, { title: snapshot.title, body: snapshot.body, properties: snapshot.properties, ...(snapshot.tags ? { tags: snapshot.tags } : {}) }, { force });
        if (res.ok) {
          outcome = 'saved';
          baseRev.current = res.rev;
          inConflict.current = false;
          setConflict(null);
          setErrorMsg(null);
          if (latest.current === snapshot) {
            setDirty(false);
            setStatus('saved');
          }
          // Like renaming a file in Obsidian, links in other notes follow.
          const before = savedTitle.current;
          savedTitle.current = snapshot.title;
          if (before.trim() !== snapshot.title.trim()) {
            const changed = await cascadeRename(before, snapshot.title, { type: 'note', id: initial.id });
            await refreshLinksForTitle(snapshot.title);
            if (changed) toast(`${changed} ${changed === 1 ? 'Link wurde' : 'Links wurden'} auf den neuen Titel angepasst.`);
            // The note may link to itself.
            const cur = await db.notes.get(initial.id);
            if (cur && cur.rev !== baseRev.current && latest.current === snapshot) adopt(cur);
          }
        } else if (res.reason === 'conflict') {
          outcome = 'conflict';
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
    return outcome;
  }, [initial.id, toast, setDirty, adopt]);

  /** Saves, then closes. If saving is impossible the note stays open with the reason; closing again offers to discard. */
  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    const alreadyShown = !!conflict || !!errorMsg;
    const ok = (await save()) === 'saved';
    if (!ok && alreadyShown && (await confirm({ title: 'Ohne Speichern schließen?', body: 'Deine Änderungen an dieser Notiz gehen dabei verloren.', confirmLabel: 'Änderungen verwerfen', danger: true }))) setDirty(false);
    if (ok || !dirty.current) onClose();
    else closing.current = false;
  };

  // Left without `close` (a link in the note, the back button): there is no window left to ask in,
  // so a conflict keeps this text and puts the other one under „Frühere Versionen“.
  const leave = useRef(async () => {});
  leave.current = async () => {
    let outcome = await save();
    if (outcome === 'conflict') {
      outcome = await save(true);
      if (outcome === 'saved') toast('Die Notiz wurde auch an anderer Stelle geändert. Deine Version ist gespeichert, die andere liegt unter „Frühere Versionen“.');
    }
    if (outcome !== 'saved') toast('Die Notiz konnte nicht gespeichert werden.', { kind: 'error' });
    setDirty(false);
  };
  useEffect(() => () => { if (dirty.current) void leave.current(); }, []);
  useEffect(() => registerFlusher(async () => { await save(); }), [save]);

  // ⌘S saves instead of opening the browser's "Save page" dialog; ⌘E switches between editing and reading.
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => undefined);
  shortcuts.current = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key !== 's' && key !== 'e') return;
    e.preventDefault();
    if (key === 's') void save();
    else setMode(mode === 'edit' ? 'read' : 'edit');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const change = (next: Snapshot) => {
    setDoc(next);
    latest.current = next;
    setDirty(true);
    setStatus('unsaved');
  };
  const candidates = useMemo(() => [...targets.notes, ...targets.tasks], [targets]);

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
    <Dialog open onClose={() => void close()} className="note-dialog" fullOnMobile initialFocus={initialFocus} keepOnEscape={editorUsesEscape}
      title={<>Notiz{path.length > 0 && <span className="note-dialog-path"> in {path.map((f) => f.name).join(' › ')}</span>}</>}
      actions={<>
        <Segmented label="Ansicht" value={mode} onChange={setMode} options={[{ value: 'edit', label: 'Bearbeiten' }, { value: 'read', label: 'Lesen' }]} />
        {headings.length > 0 && (
          <Menu label="Gliederung" trigger={<><ListTree size={15} /><span className="sr-only">Gliederung</span></>} items={[
            { heading: 'Gliederung' },
            ...headings.map((h) => ({ label: `${'\u2003'.repeat(Math.max(0, h.level - Math.min(...headings.map((x) => x.level))))}${h.text}`, onSelect: () => goToHeading(h) })),
          ]} />
        )}
        <Menu label="Farbe" trigger={<><NoteColorDot color={meta.color} className="note-dot-lg" /><span className="sr-only">Farbe: {noteColorLabel(meta.color)}</span></>} items={noteColorMenu(meta)} />
        <button type="button" className="icon-btn" aria-pressed={meta.pinned} aria-label={meta.pinned ? 'Nicht mehr anheften' : 'Anheften'} onClick={() => updateNoteMeta(meta.id, { pinned: !meta.pinned })}><Pin size={17} fill={meta.pinned ? 'currentColor' : 'none'} /></button>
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
            setDirty(false);
            const old = await deleteNote(meta.id);
            onClose();
            if (old) toast('Notiz gelöscht', { undo: () => restoreDeletedNote(old) });
          } },
        ]} />
      </>}
      footer={<>
        {conflict ? <SaveIndicator state="conflict" /> : errorMsg ? <SaveIndicator state="error" /> : status ? <SaveIndicator state={status} />
          : <span className="save-state">Bearbeitet {new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(meta.updatedAt)}</span>}
        <button type="button" className="btn btn-primary" title="Speichern (⌘S)" onClick={() => void save()}>{t.common.save}</button>
      </>}>
      <div>
      {errorMsg && <div style={{ marginBottom: 12 }}><Callout kind="error">{errorMsg} <button className="btn btn-sm" onClick={() => void save()}>Erneut versuchen</button></Callout></div>}
      {conflict && (
        <div style={{ marginBottom: 12 }}>
          <Callout kind="warn">
            <strong>Diese Notiz wurde an anderer Stelle geändert</strong> (z. B. in einem anderen Tab). Deine Änderungen wurden noch nicht gespeichert.
            <div className="row-wrap" style={{ marginTop: 8 }}>
              <button className="btn btn-sm" onClick={async () => { await save(true); toast('Deine Version wurde gespeichert. Die andere ist unter „Frühere Versionen“ abrufbar.'); }}>Meine Version behalten</button>
              <button className="btn btn-sm" onClick={() => { inConflict.current = false; setDirty(false); adopt(conflict); setConflict(null); setStatus(null); }}>Andere Version laden (meine verwerfen)</button>
            </div>
          </Callout>
        </div>
      )}
      {meta.archived && <div style={{ marginBottom: 12 }}><Callout>Diese Notiz ist archiviert.</Callout></div>}

      <label htmlFor="note-title" className="sr-only">Titel</label>
      <input id="note-title" className="input-bare input-title" placeholder="Ohne Titel" value={doc.title} maxLength={500}
        onChange={(e) => change({ ...latest.current, title: e.target.value })}
        onKeyDown={(e) => {
          // Enter (or ↓ at the end) continues in the note body, as in Obsidian.
          const atEnd = e.currentTarget.selectionStart === e.currentTarget.value.length;
          if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || (e.key === 'ArrowDown' && atEnd)) {
            e.preventDefault();
            document.querySelector<HTMLElement>('.md-cm .cm-content')?.focus();
          }
        }}
        enterKeyHint="next" />
      <div style={{ margin: '8px 0 12px' }}><TagInput value={doc.tags ?? meta.tags} onChange={(tags) => change({ ...latest.current, tags })} id="note-tags" /></div>
      {showProps
        ? <div style={{ marginBottom: 16 }}><PropertiesEditor value={doc.properties} onChange={(properties) => change({ ...latest.current, properties })} /></div>
        : <button type="button" className="btn btn-sm btn-ghost" style={{ marginBottom: 12 }} onClick={() => setShowProps(true)}>+ Eigenschaften</button>}

      {mode === 'edit'
        ? <MarkdownEditor ref={editorRef} value={doc.body} onChange={(body) => change({ ...latest.current, body })} candidates={candidates} resolve={targets.resolve} selfId={initial.id} folderId={meta.folderId} />
        : <MarkdownView body={doc.body} folderId={meta.folderId} selfId={initial.id} onToggleTask={(i) => change({ ...latest.current, body: toggleTaskCheckbox(latest.current.body, i) })} />}

      <div className="grid-2" style={{ marginTop: 40 }}>
        <section className="card"><LinksPanel self={{ type: 'note', id: meta.id }} /><UnlinkedMentions noteId={meta.id} title={doc.title} /></section>
        <section className="card"><RemindersInline sourceType="note" sourceId={meta.id} title={doc.title || 'Notiz'} /></section>
      </div>

      <PromptDialog open={templateName !== null} title="Als Vorlage speichern" label="Name der Vorlage" initial={templateName ?? ''} confirmLabel="Vorlage speichern" onClose={() => setTemplateName(null)} onSubmit={async (name) => { await saveAsTemplate(name, doc.title, doc.body, doc.properties); toast('Vorlage gespeichert. {{date}}, {{time}} und {{title}} werden beim Anlegen ersetzt.'); }} />
      <RevisionsDialog open={historyOpen} noteId={meta.id} onClose={() => setHistoryOpen(false)} locale={s.locale} onRestore={async (revId) => {
        if (dirty.current) await save();
        const res = await restoreRevision(meta.id, revId, baseRev.current);
        if (res.ok) { const n = await db.notes.get(meta.id); if (n) adopt(n); toast('Version wiederhergestellt'); }
        else toast('Wiederherstellen nicht möglich – die Notiz wurde zwischenzeitlich geändert.', { kind: 'error' });
        setHistoryOpen(false);
      }} />
      </div>
    </Dialog>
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
