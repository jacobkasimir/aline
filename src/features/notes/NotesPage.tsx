import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, ArrowDownUp, CalendarDays, X, ChevronDown, ChevronRight, FileStack, Folder, FolderPlus, LayoutGrid, List, NotebookText, Pin, Plus, Star } from 'lucide-react';
import { db } from '../../db/db';
import { NONE } from '../../ui/empty';
import type { NoteFolder } from '../../db/types';
import { pruneOrphanAttachments } from '../../db/services/attachments';
import { countFolderContents, createFolder, createNote, createNoteFromTemplate, deleteFolder, deleteTemplate, descendantFolderIds, moveFolder, openDailyNote, updateFolder, updateTemplate } from '../../db/services/notes';
import { reorderSibling, wouldCycle } from '../../db/services/habits';
import { markdownPlainText } from '../../domain/markdown';
import { useSettings } from '../../app/context';
import { EmptyState, PageHeader } from '../../ui/Basics';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { PromptDialog } from '../../ui/PromptDialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { folderPath } from './folders';
import { childrenOf } from '../habits/groups';
import { NOTES_SORT_LABEL, sectionNotes, storeNotesSort, storeNotesView, storedNotesSort, storedNotesView, type NotesSort, type NotesView } from './noteList';
import { NoteColorDot } from './NoteColor';
import { NOTE_COLORS, isNoteColor, noteColorLabel, type NoteColor as NoteColorKey } from '../../domain/noteColors';
import { NoteCard, NoteRow, useNoteActions } from './NoteListItems';
import { NotesTree } from './NotesTree';
import './notes.css';

/** Unreferenced attachments are cleaned up once per app start (they may stem from deletions on other devices). */
let pruned = false;

export default function NotesPage() {
  const s = useSettings();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const folderSel = params.get('folder');
  const filter = params.get('filter') ?? 'all';
  const colorParam = params.get('color');
  const colorSel = colorParam === 'none' ? 'none' : isNoteColor(colorParam) ? colorParam : null;
  const tagSel = params.get('tag');
  const [sort, setSortState] = useState<NotesSort>(storedNotesSort);
  const setSort = (v: NotesSort) => {
    setSortState(v);
    storeNotesSort(v);
  };
  const [query, setQuery] = useState('');
  const [creatingFolder, setCreatingFolder] = useState<{ parent: string | null } | null>(null);
  const [renaming, setRenaming] = useState<NoteFolder | null>(null);
  const [moving, setMoving] = useState<NoteFolder | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [view, setViewState] = useState<NotesView>(storedNotesView);
  const setView = (v: NotesView) => {
    setViewState(v);
    storeNotesView(v);
  };
  const actions = useNoteActions();
  useEffect(() => {
    if (pruned) return;
    pruned = true;
    void pruneOrphanAttachments().catch(() => { /* best effort */ });
  }, []);

  const notes = useLiveQuery(() => db.notes.orderBy('updatedAt').reverse().toArray(), []);
  const folders = useLiveQuery(() => db.noteFolders.toArray(), []) ?? NONE;
  const templates = useLiveQuery(() => db.noteTemplates.toArray(), []) ?? [];

  const set = (k: string, v: string | null) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };

  const q = query.trim().toLowerCase();
  const list = useMemo(() => {
    const scope = folderSel ? new Set([folderSel, ...descendantFolderIds(folders, folderSel)]) : null;
    return (notes ?? []).filter((n) => {
    if (showArchived ? !n.archived : n.archived) return false;
    if (filter === 'favorites' && !n.favorite) return false;
    if (filter === 'pinned' && !n.pinned) return false;
    if (scope && (!n.folderId || !scope.has(n.folderId))) return false;
    if (colorSel && (colorSel === 'none' ? !!n.color : n.color !== colorSel)) return false;
    if (tagSel && !n.tags.includes(tagSel)) return false;
    if (q && !`${n.title} ${markdownPlainText(n.body)} ${n.tags.join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [notes, filter, folderSel, folders, q, showArchived, colorSel, tagSel]);
  // Recomputed with the list; "Heute"/"Gestern" only shift at midnight, which a re-render picks up.
  const sections = useMemo(() => sectionNotes(list, sort, new Date(), s.locale), [list, sort, s.locale]);
  // Colours and tags in use (in this folder and archive state), for the filter chips.
  const inScope = useMemo(() => (notes ?? []).filter((n) => (showArchived ? n.archived : !n.archived)), [notes, showArchived]);
  const usedColors = useMemo(() => NOTE_COLORS.filter((c) => inScope.some((n) => n.color === c.key)), [inScope]);
  const usedTags = useMemo(() => {
    const count = new Map<string, number>();
    for (const n of inScope) for (const tag of n.tags) count.set(tag, (count.get(tag) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de')).map(([tag]) => tag);
  }, [inScope]);

  const newNote = async (templateId?: string) => {
    const n = templateId ? await createNoteFromTemplate(templateId, folderSel) : await createNote({ folderId: folderSel });
    navigate(`/notes/${n.id}`);
  };

  const removeFolder = async (f: NoteFolder) => {
    const c = await countFolderContents(f.id);
    if (c.notes === 0 && c.folders === 0) {
      if (await confirm({ title: `Ordner „${f.name}“ löschen?`, body: 'Der Ordner ist leer.', confirmLabel: 'Löschen', danger: true })) await deleteFolder(f.id, 'move');
      return;
    }
    setDeleting({ folder: f, ...c });
  };
  const [deleting, setDeleting] = useState<{ folder: NoteFolder; notes: number; folders: number } | null>(null);

  const visibleFolders = folders.filter((f) => showArchived || !f.archived);
  const renderTree = (parent: string | null, depth: number) => {
    const kids = childrenOf(visibleFolders, parent);
    if (!kids.length) return null;
    return (
      <ul className="tree" role={depth ? 'group' : 'tree'} aria-label={depth ? undefined : 'Ordner'}>
        {kids.map((f, i) => {
          const hasKids = visibleFolders.some((x) => x.parentId === f.id);
          return (
            <li key={f.id} role="treeitem" aria-expanded={hasKids ? !f.collapsed : undefined} aria-selected={folderSel === f.id}>
              <div className="tree-item" aria-current={folderSel === f.id ? 'true' : undefined}>
                {hasKids ? <button type="button" className="tree-toggle" aria-label={f.collapsed ? `${f.name} aufklappen` : `${f.name} zuklappen`} onClick={() => updateFolder(f.id, { collapsed: !f.collapsed })}>{f.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button> : <span style={{ width: 22 }} />}
                <button type="button" className="tree-link" onClick={() => set('folder', f.id)}><Folder size={15} color="var(--text-tertiary)" /><span>{f.name}</span>{f.archived && <span className="badge">{t.common.archived}</span>}</button>
                <span className="tree-actions">
                  <Menu size="sm" label={`Aktionen für Ordner ${f.name}`} items={[
                    { label: 'Unterordner anlegen', onSelect: () => setCreatingFolder({ parent: f.id }) },
                    { label: t.common.rename, onSelect: () => setRenaming(f) },
                    { label: `${t.common.move} …`, onSelect: () => setMoving(f) },
                    { label: t.common.moveUp, disabled: i === 0, onSelect: () => reorderSibling('noteFolders', kids, f.id, -1) },
                    { label: t.common.moveDown, disabled: i === kids.length - 1, onSelect: () => reorderSibling('noteFolders', kids, f.id, 1) },
                    { heading: 'Standardvorlage' },
                    { label: 'Keine', disabled: !f.defaultTemplateId, onSelect: () => updateFolder(f.id, { defaultTemplateId: undefined }) },
                    ...templates.map((tp) => ({ label: tp.name, disabled: f.defaultTemplateId === tp.id, onSelect: () => updateFolder(f.id, { defaultTemplateId: tp.id }) })),
                    { separator: true },
                    { label: f.archived ? t.common.unarchive : t.common.archive, onSelect: () => updateFolder(f.id, { archived: !f.archived }) },
                    { label: `${t.common.delete} …`, danger: true, onSelect: () => removeFolder(f) },
                  ]} />
                </span>
              </div>
              {!f.collapsed && renderTree(f.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  const nowDate = new Date();
  const path = folderPath(folders, folderSel);
  const currentFolder = folders.find((f) => f.id === folderSel);

  return (
    <div className="page">
      <PageHeader title={currentFolder?.name ?? t.nav.notes}
        actions={<>
          <button className="btn" onClick={() => void openDailyNote().then((n) => navigate(`/notes/${n.id}`))} title="Notiz für heute öffnen oder anlegen"><CalendarDays size={16} /> Heute</button>
          <button className="btn" onClick={() => setTemplatesOpen(true)}><FileStack size={16} /> Vorlagen</button>
          {templates.length > 0 && <Menu trigger={<>Aus Vorlage</>} label="Neue Notiz aus Vorlage" items={templates.map((tp) => ({ label: tp.name, onSelect: () => newNote(tp.id) }))} />}
          <button className="btn btn-primary" onClick={() => newNote()}><Plus size={16} /> Notiz</button>
        </>}>
        {path.length > 0 && <nav className="breadcrumbs" aria-label="Pfad" style={{ marginBottom: 4 }}><button type="button" onClick={() => set('folder', null)}>{t.nav.notes}</button>{path.slice(0, -1).map((f) => <span key={f.id} className="row" style={{ gap: 4 }}>›<button type="button" onClick={() => set('folder', f.id)}>{f.name}</button></span>)}</nav>}
      </PageHeader>
      <div className="split">
        <aside className="stack-sm" aria-label="Ordner">
          <div className="hide-mobile stack-sm">
            <div className="tree-item" aria-current={!folderSel ? 'true' : undefined}><span style={{ width: 22 }} /><button type="button" className="tree-link" onClick={() => set('folder', null)}><NotebookText size={15} color="var(--text-tertiary)" /><span>Alle Notizen</span></button><button type="button" className="icon-btn icon-btn-sm" aria-label="Neuer Ordner" onClick={() => setCreatingFolder({ parent: null })}><FolderPlus size={15} /></button></div>
            {renderTree(null, 0)}
          </div>
          <div className="show-mobile row">
            <label htmlFor="nf-mobile" className="sr-only">Ordner</label>
            <select id="nf-mobile" className="select" value={folderSel ?? ''} onChange={(e) => set('folder', e.target.value || null)}>
              <option value="">Alle Notizen</option>
              {folders.filter((f) => !f.archived).map((f) => <option key={f.id} value={f.id}>{folderPath(folders, f.id).map((x) => x.name).join(' › ')}</option>)}
            </select>
            <button type="button" className="icon-btn" aria-label="Neuer Ordner" onClick={() => setCreatingFolder({ parent: folderSel })}><FolderPlus size={18} /></button>
          </div>
          <details className="notes-mobile-tree">
            <summary>Ordner &amp; Notizen</summary>
            <NotesTree />
          </details>
          <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowArchived((x) => !x)}><Archive size={14} /> {showArchived ? 'Aktive zeigen' : 'Archiv'}</button>
        </aside>
        <section style={{ minWidth: 0 }} className="stack">
          <div className="row-wrap">
            <input className="input" type="search" style={{ flex: 1, minWidth: 180 }} placeholder="Notizen filtern …" aria-label="Notizen filtern" value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="segmented" role="group" aria-label="Filter">
              <button type="button" aria-pressed={filter === 'all'} onClick={() => set('filter', null)}>Alle</button>
              <button type="button" aria-pressed={filter === 'pinned'} onClick={() => set('filter', 'pinned')}><Pin size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Angeheftet</button>
              <button type="button" aria-pressed={filter === 'favorites'} onClick={() => set('filter', 'favorites')}><Star size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Favoriten</button>
            </div>
            <Menu label="Sortieren" trigger={<><ArrowDownUp size={15} /> <span className="hide-mobile">{NOTES_SORT_LABEL[sort]}</span><span className="sr-only show-mobile">Sortieren: {NOTES_SORT_LABEL[sort]}</span></>} items={[
              { heading: 'Sortieren nach' },
              ...(Object.keys(NOTES_SORT_LABEL) as NotesSort[]).map((k) => ({ label: NOTES_SORT_LABEL[k] + (sort === k ? ' ✓' : ''), onSelect: () => setSort(k) })),
            ]} />
            <div className="segmented" role="group" aria-label="Darstellung">
              <button type="button" aria-pressed={view === 'list'} aria-label="Liste" title="Liste" onClick={() => setView('list')}><List size={15} /></button>
              <button type="button" aria-pressed={view === 'gallery'} aria-label="Galerie" title="Galerie" onClick={() => setView('gallery')}><LayoutGrid size={15} /></button>
            </div>
          </div>
          {(usedColors.length > 0 || usedTags.length > 0 || colorSel || tagSel) && (
            <div className="note-filters" role="group" aria-label="Nach Farbe oder Schlagwort filtern">
              {usedColors.map((c) => (
                <button key={c.key} type="button" className="chip note-filter-color" aria-pressed={colorSel === c.key} title={c.label} onClick={() => set('color', colorSel === c.key ? null : c.key)}>
                  <NoteColorDot color={c.key} /><span className={colorSel === c.key ? '' : 'sr-only'}>{c.label}</span>
                </button>
              ))}
              {usedColors.length > 0 && <button type="button" className="chip" aria-pressed={colorSel === 'none'} onClick={() => set('color', colorSel === 'none' ? null : 'none')}>Ohne Farbe</button>}
              {usedColors.length > 0 && usedTags.length > 0 && <span className="note-filters-sep" aria-hidden />}
              {usedTags.slice(0, 12).map((tag) => (
                <button key={tag} type="button" className="chip" aria-pressed={tagSel === tag} onClick={() => set('tag', tagSel === tag ? null : tag)}>#{tag}</button>
              ))}
              {tagSel && !usedTags.slice(0, 12).includes(tagSel) && <button type="button" className="chip" aria-pressed onClick={() => set('tag', null)}>#{tagSel}</button>}
              {(colorSel || tagSel) && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => { const n = new URLSearchParams(params); n.delete('color'); n.delete('tag'); setParams(n, { replace: true }); }}>
                  <X size={14} /> Filter zurücksetzen{colorSel ? ` (${noteColorLabel(colorSel === 'none' ? undefined : colorSel)})` : ''}
                </button>
              )}
            </div>
          )}
          {notes === undefined ? null : list.length === 0 ? (
            <div className="card"><EmptyState icon={<NotebookText size={20} />} title={q || filter !== 'all' || colorSel || tagSel ? 'Keine passenden Notizen' : showArchived ? 'Keine archivierten Notizen' : 'Noch keine Notizen hier'} action={!showArchived ? <button className="btn" onClick={() => newNote()}><Plus size={16} /> Notiz anlegen</button> : undefined}>
              {!q && !showArchived && 'Notizen verbinden freien Text mit strukturierten Feldern — etwa Status, Deadline und Budget eines Projekts.'}
            </EmptyState></div>
          ) : (
            <div className="note-sections">
              {sections.map((sec) => (
                <section key={sec.key} className="note-section" aria-labelledby={`ns-${sec.key}`}>
                  <h2 id={`ns-${sec.key}`} className="group-label">{sec.key === 'pinned' && <Pin size={12} aria-hidden />}{sec.key.startsWith('color-') && sec.key !== 'color-none' && <NoteColorDot color={sec.key.slice(6) as NoteColorKey} />}{sec.label}</h2>
                  {view === 'gallery' ? (
                    <ul className="note-gallery">
                      {sec.notes.map((n) => <NoteCard key={n.id} note={n} folders={folders} showFolder={!folderSel} now={nowDate} locale={s.locale} actions={actions} />)}
                    </ul>
                  ) : (
                    <ul className="note-list card card-flush">
                      {sec.notes.map((n) => <NoteRow key={n.id} note={n} folders={folders} showFolder={!folderSel} now={nowDate} locale={s.locale} actions={actions} />)}
                    </ul>
                  )}
                </section>
              ))}
              <p className="small muted note-count">{list.length === 1 ? '1 Notiz' : `${list.length} Notizen`}<span className="note-swipe-hint"> · Wischen: links löschen, rechts anheften</span></p>
            </div>
          )}
        </section>
      </div>

      <PromptDialog open={!!creatingFolder} title={creatingFolder?.parent ? 'Neuer Unterordner' : 'Neuer Ordner'} label={t.common.name} confirmLabel={t.common.create} onClose={() => setCreatingFolder(null)} onSubmit={async (n) => { const f = await createFolder(n, creatingFolder?.parent ?? null); set('folder', f.id); }} />
      <PromptDialog open={!!renaming} title="Ordner umbenennen" label={t.common.name} initial={renaming?.name} onClose={() => setRenaming(null)} onSubmit={(n) => updateFolder(renaming!.id, { name: n })} />
      {moving && (
        <Dialog open onClose={() => setMoving(null)} title={`„${moving.name}“ verschieben`}>
          <ul className="list card card-flush">
            <li className="list-row clickable"><button type="button" className="row-button" disabled={moving.parentId === null} onClick={async () => { await moveFolder(moving.id, null); setMoving(null); }}><span className="row-title">{t.common.topLevel}</span></button></li>
            {folders.filter((f) => !wouldCycle(folders, moving.id, f.id) && f.id !== moving.parentId).map((f) => (
              <li key={f.id} className="list-row clickable"><button type="button" className="row-button" onClick={async () => { try { await moveFolder(moving.id, f.id); setMoving(null); } catch (e) { toast((e as Error).message, { kind: 'error' }); } }}><span className="row-title">{folderPath(folders, f.id).map((x) => x.name).join(' › ')}</span></button></li>
            ))}
          </ul>
        </Dialog>
      )}
      {deleting && <DeleteFolderDialog info={deleting} onClose={() => setDeleting(null)} onDone={() => { if (folderSel === deleting.folder.id) set('folder', null); }} />}
      {actions.dialogs}
      <TemplatesDialog open={templatesOpen} onClose={() => setTemplatesOpen(false)} onUse={(id) => { setTemplatesOpen(false); void newNote(id); }} />
    </div>
  );
}

function DeleteFolderDialog({ info, onClose, onDone }: { info: { folder: NoteFolder; notes: number; folders: number }; onClose: () => void; onDone: () => void }) {
  const [policy, setPolicy] = useState<'move' | 'delete'>('move');
  const [typed, setTyped] = useState('');
  const toast = useToast();
  const ok = policy === 'move' || typed.trim() === info.folder.name;
  return (
    <Dialog open onClose={onClose} title={`Ordner „${info.folder.name}“ löschen`} footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-danger-solid" disabled={!ok} onClick={async () => { await deleteFolder(info.folder.id, policy); onClose(); onDone(); toast('Ordner gelöscht'); }}>Ordner löschen</button></>}>
      <p className="muted">Enthält {info.notes} Notiz{info.notes === 1 ? '' : 'en'}{info.folders ? ` und ${info.folders} Unterordner` : ''} (einschließlich Unterordnern).</p>
      <label className="option-card"><input type="radio" name="fp" checked={policy === 'move'} onChange={() => setPolicy('move')} /><span>Inhalte in den übergeordneten Ordner verschieben</span></label>
      <label className="option-card"><input type="radio" name="fp" checked={policy === 'delete'} onChange={() => setPolicy('delete')} /><span>Ordner, Unterordner und alle enthaltenen Notizen endgültig löschen</span></label>
      {policy === 'delete' && <div className="field"><label htmlFor="df-confirm">Zur Bestätigung den Ordnernamen „{info.folder.name}“ eingeben</label><input id="df-confirm" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} /></div>}
    </Dialog>
  );
}

function TemplatesDialog({ open, onClose, onUse }: { open: boolean; onClose: () => void; onUse: (id: string) => void }) {
  const templates = useLiveQuery(() => db.noteTemplates.toArray(), []) ?? [];
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  return (
    <Dialog open={open} onClose={onClose} title="Vorlagen">
      <p className="small muted">Speichere eine Notiz über ihr Menü als Vorlage. Neue Notizen aus einer Vorlage sind unabhängige Kopien — Änderungen an der Vorlage wirken sich nicht auf bestehende Notizen aus.</p>
      {templates.length === 0 ? <p className="muted">Noch keine Vorlagen.</p> : (
        <ul className="list card card-flush">
          {templates.map((tp) => (
            <li key={tp.id} className="list-row">
              <span style={{ flex: 1 }}>{tp.name}</span>
              <button className="btn btn-sm" onClick={() => onUse(tp.id)}>Verwenden</button>
              <Menu size="sm" label={`Aktionen für Vorlage ${tp.name}`} items={[
                { label: t.common.rename, onSelect: () => setRenaming({ id: tp.id, name: tp.name }) },
                { label: t.common.delete, danger: true, onSelect: async () => { if (await confirm({ title: `Vorlage „${tp.name}“ löschen?`, body: 'Bestehende Notizen bleiben unverändert.', confirmLabel: 'Löschen', danger: true })) await deleteTemplate(tp.id); } },
              ]} />
            </li>
          ))}
        </ul>
      )}
      <PromptDialog open={!!renaming} title="Vorlage umbenennen" label={t.common.name} initial={renaming?.name} onClose={() => setRenaming(null)} onSubmit={(name) => updateTemplate(renaming!.id, { name })} />
    </Dialog>
  );
}
