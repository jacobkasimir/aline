import { db, now } from '../db';
import type { EntityLink, ItemRef, Note, NoteAttachment, NoteFolder, NoteProperties, NoteRevision, NoteTemplate } from '../types';
import { stableId, uuid } from '../../domain/ids';
import { applyTemplateVariables, attachmentNames, extractWikiLinks, renameWikiLinks, wikiResolver } from '../../domain/markdown';
import { todayKey } from '../../domain/dates';
import { deleteLinksFor, refKey } from './links';
import { wouldCycle } from './habits';
import { referencedAttachmentNames } from './attachments';

export const REVISION_INTERVAL_MS = 10 * 60_000;
export const MAX_REVISIONS = 20;

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export async function createFolder(name: string, parentId: string | null): Promise<NoteFolder> {
  const ts = now();
  const f: NoteFolder = { id: uuid(), name: name.trim() || 'Ordner', parentId, order: ts, collapsed: false, archived: false, createdAt: ts, updatedAt: ts };
  await db.noteFolders.add(f);
  return f;
}

export async function updateFolder(id: string, patch: Partial<NoteFolder>): Promise<void> {
  await db.noteFolders.update(id, { ...patch, updatedAt: now() });
}

export async function moveFolder(id: string, parentId: string | null): Promise<void> {
  await db.transaction('rw', db.noteFolders, async () => {
    const all = await db.noteFolders.toArray();
    if (wouldCycle(all, id, parentId)) throw new Error('Ein Ordner kann nicht in sich selbst oder einen Unterordner verschoben werden.');
    await db.noteFolders.update(id, { parentId, order: now(), updatedAt: now() });
  });
}

export function descendantFolderIds(folders: NoteFolder[], id: string): string[] {
  const out: string[] = [];
  const walk = (pid: string) => {
    for (const f of folders) if (f.parentId === pid) {
      out.push(f.id);
      walk(f.id);
    }
  };
  walk(id);
  return out;
}

/**
 * Deletes a folder. 'move' moves its notes and subfolders to the parent
 * folder; 'delete' removes the folder, all subfolders and all contained notes.
 */
export async function deleteFolder(id: string, policy: 'move' | 'delete'): Promise<void> {
  await db.transaction('rw', [db.noteFolders, db.notes, db.noteRevisions, db.links, db.reminders, db.noteAttachments, db.noteTemplates], async () => {
    const all = await db.noteFolders.toArray();
    const f = all.find((x) => x.id === id);
    if (!f) return;
    if (policy === 'move') {
      await db.notes.where('folderId').equals(id).modify((n) => { n.folderId = f.parentId; });
      await db.noteFolders.where('parentId').equals(id).modify({ parentId: f.parentId });
      await db.noteFolders.delete(id);
      return;
    }
    const ids = [id, ...descendantFolderIds(all, id)];
    const notes = await db.notes.where('folderId').anyOf(ids).toArray();
    for (const n of notes) await deleteNoteInner(n.id);
    await db.noteFolders.bulkDelete(ids);
  });
}

export async function countFolderContents(id: string): Promise<{ notes: number; folders: number }> {
  const all = await db.noteFolders.toArray();
  const ids = [id, ...descendantFolderIds(all, id)];
  return { notes: await db.notes.where('folderId').anyOf(ids).count(), folders: ids.length - 1 };
}

// ---------------------------------------------------------------------------
// Wiki links → link index
// ---------------------------------------------------------------------------

/**
 * Keeps the link index in sync with the `[[…]]` links of one note. Only links with
 * origin 'wikilink' are touched; links created by hand stay. Must run inside a
 * transaction that includes notes, tasks and links.
 */
async function syncWikiLinks(note: Pick<Note, 'id' | 'body'>): Promise<void> {
  const from: ItemRef = { type: 'note', id: note.id };
  const fromKey = refKey(from);
  const resolve = wikiResolver(
    (await db.notes.toArray()).map((n) => ({ id: n.id, title: n.title })),
    (await db.tasks.toArray()).map((t) => ({ id: t.id, title: t.title })),
  );
  const wanted = new Map<string, ItemRef>();
  for (const l of extractWikiLinks(note.body)) {
    const target = resolve(l);
    if (target && !(target.type === 'note' && target.id === note.id)) wanted.set(refKey(target), target);
  }
  const existing = await db.links.where('fromKey').equals(fromKey).toArray();
  for (const l of existing) if (l.origin === 'wikilink' && !wanted.has(l.toKey)) await db.links.delete(l.id);
  for (const [toKey, to] of wanted) {
    if (existing.some((l) => l.toKey === toKey)) continue;
    await db.links.put({ id: stableId('link', fromKey, toKey), from, to, fromKey, toKey, createdAt: now(), origin: 'wikilink' } satisfies EntityLink);
  }
}

/** Rebuilds the wiki-link index of every note (only differences are written). */
export async function rebuildWikiLinks(): Promise<void> {
  await db.transaction('rw', db.notes, db.tasks, db.links, async () => {
    for (const n of await db.notes.toArray()) await syncWikiLinks(n);
  });
}

/**
 * After a note or task was renamed: rewrites `[[Old]]` links in all notes to `[[New]]`,
 * like Obsidian does. Skipped if another note or task still carries the old title
 * (the links would then still be valid for that one).
 */
export async function cascadeRename(oldTitle: string, newTitle: string, renamed: ItemRef): Promise<number> {
  const o = oldTitle.trim();
  if (!o || o.toLocaleLowerCase('de') === newTitle.trim().toLocaleLowerCase('de')) return 0;
  return db.transaction('rw', db.notes, db.tasks, db.links, async () => {
    const same = (t: string) => t.trim().toLocaleLowerCase('de') === o.toLocaleLowerCase('de');
    const stillTaken =
      (await db.notes.filter((n) => same(n.title) && !(renamed.type === 'note' && n.id === renamed.id)).count()) > 0 ||
      (await db.tasks.filter((t) => same(t.title) && !(renamed.type === 'task' && t.id === renamed.id)).count()) > 0;
    if (stillTaken) return 0;
    let changed = 0;
    for (const n of await db.notes.toArray()) {
      const body = renameWikiLinks(n.body, o, newTitle.trim());
      if (body === n.body) continue;
      await db.notes.put({ ...n, body, rev: n.rev + 1, updatedAt: now() });
      changed++;
    }
    return changed;
  });
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

function wallTime(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fromTemplate(t: NoteTemplate, title: string): { title: string; body: string; properties: NoteProperties } {
  const finalTitle = title || applyTemplateVariables(t.title, { title: '', date: todayKey(), time: wallTime() });
  const vars = { title: finalTitle, date: todayKey(), time: wallTime() };
  const properties: NoteProperties = {};
  for (const [k, v] of Object.entries(t.properties ?? {})) properties[k] = typeof v === 'string' ? applyTemplateVariables(v, vars) : Array.isArray(v) ? [...v] : v;
  return { title: finalTitle, body: applyTemplateVariables(t.body, vars), properties };
}

export async function createNote(input: { title?: string; folderId?: string | null; body?: string; properties?: NoteProperties; tags?: string[]; templateId?: string }): Promise<Note> {
  const ts = now();
  let title = input.title ?? '';
  let body = input.body;
  let properties = input.properties;
  let templateId = input.templateId;
  if (body === undefined && input.folderId) {
    const folder = await db.noteFolders.get(input.folderId);
    if (folder?.defaultTemplateId) {
      const t = await db.noteTemplates.get(folder.defaultTemplateId);
      if (t) {
        ({ title, body, properties } = fromTemplate(t, title));
        templateId = t.id;
      }
    }
  }
  const n: Note = {
    id: uuid(),
    title: title.slice(0, 500),
    folderId: input.folderId ?? null,
    tags: input.tags ?? [],
    pinned: false,
    favorite: false,
    archived: false,
    body: body ?? '',
    properties: properties ?? {},
    rev: 1,
    ...(templateId ? { templateId } : {}),
    createdAt: ts,
    updatedAt: ts,
  };
  await db.transaction('rw', db.notes, db.tasks, db.links, async () => {
    await db.notes.add(n);
    if (n.body) await syncWikiLinks(n);
  });
  return n;
}

export async function createNoteFromTemplate(templateId: string, folderId: string | null): Promise<Note> {
  const t = await db.noteTemplates.get(templateId);
  if (!t) throw new Error('Vorlage nicht gefunden');
  return createNote({ ...fromTemplate(t, ''), folderId, templateId });
}

export const DAILY_FOLDER = 'Tagesnotizen';
export const DAILY_TEMPLATE = 'Tagesnotiz';

/**
 * Daily note (Obsidian): one note per day, titled `YYYY-MM-DD`, in the folder „Tagesnotizen“.
 * A template named „Tagesnotiz“ is used for new ones, if there is one.
 */
export async function openDailyNote(date: Date = new Date()): Promise<Note> {
  const title = todayKey(date);
  const found = await db.notes.filter((n) => n.title.trim() === title).first();
  if (found) return found;
  const key = (s: string) => s.trim().toLocaleLowerCase('de');
  let folder = await db.noteFolders.filter((f) => f.parentId === null && !f.archived && key(f.name) === key(DAILY_FOLDER)).first();
  folder ??= await createFolder(DAILY_FOLDER, null);
  const template = await db.noteTemplates.filter((t) => key(t.name) === key(DAILY_TEMPLATE)).first();
  const n = template
    ? await createNote({ ...fromTemplate(template, title), folderId: folder.id, templateId: template.id })
    : await createNote({ title, folderId: folder.id });
  await rebuildWikiLinks(); // `[[2026-12-07]]` links written earlier now resolve
  return n;
}

/** Opens the note with this title, or creates it (clicking an unresolved `[[link]]`, as in Obsidian). */
export async function openOrCreateByTitle(title: string, folderId: string | null = null): Promise<Note> {
  const key = title.trim().toLocaleLowerCase('de');
  const found = await db.notes.filter((n) => n.title.trim().toLocaleLowerCase('de') === key).first();
  if (found) return found;
  const n = await createNote({ title: title.trim(), folderId });
  await rebuildWikiLinks(); // notes that already linked to this title now resolve
  return n;
}

export type NoteEditable = Pick<Note, 'title' | 'body' | 'properties' | 'tags' | 'folderId' | 'pinned' | 'favorite' | 'archived'>;
export type SaveResult = { ok: true; rev: number; updatedAt: number } | { ok: false; reason: 'conflict'; current: Note } | { ok: false; reason: 'missing' };

/**
 * Saves note edits if nobody else changed the note since `baseRev`. On a
 * revision mismatch the caller gets the current record and must resolve the
 * conflict explicitly — nothing is overwritten silently.
 */
export async function saveNote(id: string, baseRev: number, patch: Partial<NoteEditable>, opts: { force?: boolean } = {}): Promise<SaveResult> {
  return db.transaction('rw', [db.notes, db.noteRevisions, db.tasks, db.links], async () => {
    const cur = await db.notes.get(id);
    if (!cur) return { ok: false, reason: 'missing' } as const;
    if (cur.rev !== baseRev && !opts.force) return { ok: false, reason: 'conflict', current: cur } as const;
    const ts = now();
    if (patch.body !== undefined || patch.title !== undefined || patch.properties !== undefined) {
      const last = await db.noteRevisions.where('noteId').equals(id).reverse().sortBy('savedAt');
      if (!last[0] || ts - last[0].savedAt > REVISION_INTERVAL_MS || opts.force) {
        await db.noteRevisions.add({ id: uuid(), noteId: id, rev: cur.rev, title: cur.title, body: cur.body, properties: cur.properties, savedAt: ts, reason: opts.force ? 'conflict' : 'periodic' } satisfies NoteRevision);
        const all = await db.noteRevisions.where('noteId').equals(id).sortBy('savedAt');
        if (all.length > MAX_REVISIONS) await db.noteRevisions.bulkDelete(all.slice(0, all.length - MAX_REVISIONS).map((r) => r.id));
      }
    }
    const rev = cur.rev + 1;
    const next: Note = { ...cur, ...patch, title: (patch.title ?? cur.title).slice(0, 500), rev, updatedAt: ts };
    await db.notes.put(next);
    if (patch.body !== undefined && patch.body !== cur.body) await syncWikiLinks(next);
    return { ok: true, rev, updatedAt: ts } as const;
  });
}

/** Metadata changes (pin, favorite, folder…) that don't conflict with content edits. */
export async function updateNoteMeta(id: string, patch: Partial<Pick<Note, 'tags' | 'folderId' | 'pinned' | 'favorite' | 'archived' | 'color'>>): Promise<void> {
  await db.transaction('rw', db.notes, async () => {
    const n = await db.notes.get(id);
    if (!n) return;
    const next = { ...n, ...patch };
    // `color: undefined` removes the colour instead of storing an empty value.
    if ('color' in patch && !patch.color) delete next.color;
    await db.notes.put(next);
  });
}

/** Everything a note deletion removes, so it can be undone. */
export interface DeletedNote {
  note: Note;
  revisions: NoteRevision[];
  attachments: NoteAttachment[];
}

/**
 * Deletes a note with its revisions, reminders and links, and the attachments that only it
 * (or its revisions) referenced. Must run inside a transaction that includes notes,
 * noteRevisions, noteTemplates, noteAttachments, links and reminders.
 */
async function deleteNoteInner(id: string): Promise<DeletedNote | undefined> {
  const note = await db.notes.get(id);
  const revisions = await db.noteRevisions.where('noteId').equals(id).toArray();
  await db.noteRevisions.where('noteId').equals(id).delete();
  await db.reminders.where('[sourceType+sourceId]').equals(['note', id]).delete();
  await deleteLinksFor({ type: 'note', id });
  await db.notes.delete(id);
  if (!note) return undefined;
  const candidates = new Set([note.body, ...revisions.map((r) => r.body)].flatMap((b) => [...attachmentNames(b ?? '')]));
  let attachments: NoteAttachment[] = [];
  if (candidates.size) {
    const used = await referencedAttachmentNames();
    const orphans = [...candidates].filter((n) => !used.has(n));
    attachments = (await db.noteAttachments.bulkGet(orphans)).filter((a): a is NoteAttachment => !!a);
    if (attachments.length) await db.noteAttachments.bulkDelete(attachments.map((a) => a.id));
  }
  return { note, revisions, attachments };
}

export async function deleteNote(id: string): Promise<DeletedNote | undefined> {
  return db.transaction('rw', [db.notes, db.noteRevisions, db.noteTemplates, db.noteAttachments, db.links, db.reminders], () => deleteNoteInner(id));
}

/** Undo for `deleteNote`: puts the note, its revisions and attachments back and re-indexes links. */
export async function restoreDeletedNote(d: DeletedNote): Promise<void> {
  await db.transaction('rw', [db.notes, db.noteRevisions, db.noteAttachments, db.tasks, db.links], async () => {
    await db.notes.put(d.note);
    if (d.revisions.length) await db.noteRevisions.bulkPut(d.revisions);
    if (d.attachments.length) await db.noteAttachments.bulkPut(d.attachments);
    await syncWikiLinks(d.note);
  });
  await refreshLinksForTitle(d.note.title);
}

export async function restoreRevision(noteId: string, revisionId: string, baseRev: number): Promise<SaveResult> {
  const r = await db.noteRevisions.get(revisionId);
  if (!r) return { ok: false, reason: 'missing' };
  return saveNote(noteId, baseRev, { title: r.title, body: r.body, properties: r.properties });
}

// ---------------------------------------------------------------------------
// Templates ({{title}}, {{date}}, {{time}} are filled in when a note is created)
// ---------------------------------------------------------------------------

export async function saveAsTemplate(name: string, title: string, body: string, properties: NoteProperties): Promise<NoteTemplate> {
  const ts = now();
  const t: NoteTemplate = { id: uuid(), name: name.trim() || 'Vorlage', title, body, properties: { ...properties }, createdAt: ts, updatedAt: ts };
  await db.noteTemplates.add(t);
  return t;
}

export async function updateTemplate(id: string, patch: Partial<NoteTemplate>): Promise<void> {
  await db.transaction('rw', db.noteTemplates, async () => {
    const t = await db.noteTemplates.get(id);
    if (t) await db.noteTemplates.put({ ...t, ...patch, id, updatedAt: now() });
  });
}

export async function deleteTemplate(id: string): Promise<void> {
  await db.transaction('rw', db.noteTemplates, db.noteFolders, async () => {
    await db.noteFolders.toCollection().modify((f) => {
      if (f.defaultTemplateId === id) delete f.defaultTemplateId;
    });
    await db.noteTemplates.delete(id);
  });
}

/** Re-indexes notes that mention `[[title]]` (after a note or task with that title appeared). */
export async function refreshLinksForTitle(title: string): Promise<void> {
  const needle = `[[${title.trim().toLocaleLowerCase('de')}`;
  if (needle.length <= 2) return;
  await db.transaction('rw', db.notes, db.tasks, db.links, async () => {
    for (const n of await db.notes.filter((x) => x.body.toLocaleLowerCase('de').includes(needle)).toArray()) await syncWikiLinks(n);
  });
}
