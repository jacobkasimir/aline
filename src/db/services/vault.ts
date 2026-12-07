/**
 * Obsidian-compatible export and import.
 *
 * Export (one ZIP, everything):
 *   Notizen/<Ordner>/<Titel>.md   one file per note: YAML properties + Markdown body
 *   Aufgaben/<Titel>.md           one file per task, so `[[Task]]` links also work in Obsidian
 *   Anhänge/<Datei>               note attachments (photos, sketches), embedded as `![[Datei]]`
 *   .aline/aline-backup.json      the complete Aline backup (all data except the attachment bytes,
 *                                 which are the files in `Anhänge/`; hidden from Obsidian)
 *
 * Import:
 *   - an Aline ZIP (with .aline/aline-backup.json) or a .json backup → complete restore (replaces all data)
 *   - an Obsidian vault ZIP or single .md files → notes (and Aline task files) are ADDED; files whose
 *     `aline-id` already exists are skipped, nothing is overwritten. Images the imported notes embed
 *     with `![[bild.png]]` are imported as attachments (renamed if the name is taken by another image).
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import YAML from 'yaml';
import { db, now } from '../db';
import type { Note, NoteAttachment, NoteFolder, NoteProperties, Priority, Task } from '../types';
import { createBackup, validateBackup, type ValidationReport } from './backup';
import { createFolder, rebuildWikiLinks } from './notes';
import { attachmentBaseName, attachmentNames, isImageFileName, normaliseProperties, renameAttachmentRefs, safeFileName } from '../../domain/markdown';
import { mimeForName, safeAttachmentName, sameBytes, uniqueAttachmentName } from '../../domain/attachments';
import { uuid } from '../../domain/ids';
import { isDateKey } from '../../domain/dates';
import { noteColorLabel, parseNoteColor } from '../../domain/noteColors';

export const BACKUP_PATH = '.aline/aline-backup.json';
export const ATTACHMENT_DIR = 'Anhänge';
const RESERVED = ['aline-id', 'tags', 'erstellt', 'geändert', 'angeheftet', 'favorit', 'archiviert', 'vorlage', 'farbe'];

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);

function frontmatter(data: Record<string, unknown>): string {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== false && !(Array.isArray(v) && v.length === 0)));
  if (!Object.keys(clean).length) return '';
  return `---\n${YAML.stringify(clean, { lineWidth: 0 }).trimEnd()}\n---\n`;
}

/** One note as an Obsidian `.md` file. */
export function noteToMarkdownFile(n: Pick<Note, 'id' | 'body' | 'properties' | 'tags' | 'createdAt' | 'updatedAt' | 'pinned' | 'favorite' | 'archived' | 'color'>): string {
  const fm = frontmatter({
    ...Object.fromEntries(Object.entries(n.properties ?? {}).filter(([k]) => !RESERVED.includes(k))),
    tags: n.tags,
    'aline-id': n.id,
    erstellt: iso(n.createdAt),
    geändert: iso(n.updatedAt),
    angeheftet: n.pinned,
    favorit: n.favorite,
    archiviert: n.archived,
    farbe: n.color ? noteColorLabel(n.color).toLocaleLowerCase('de') : undefined,
  });
  return `${fm}${fm ? '\n' : ''}${n.body}`;
}

const PRIORITY_DE: Record<Priority, string> = { low: 'niedrig', medium: 'mittel', high: 'hoch', urgent: 'dringend' };

function taskToMarkdownFile(t: Task, project: string | undefined): string {
  const fm = frontmatter({
    typ: 'aufgabe',
    status: t.status === 'done' ? 'erledigt' : 'offen',
    priorität: PRIORITY_DE[t.priority],
    fällig: t.dueDate,
    uhrzeit: t.dueTime,
    projekt: project,
    tags: t.tags,
    'aline-id': t.id,
    erstellt: iso(t.createdAt),
    'erledigt am': t.completedAt ? iso(t.completedAt) : undefined,
  });
  const parts = [t.description.trim(), t.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.text}`).join('\n')].filter(Boolean);
  return `${fm}\n${parts.join('\n\n')}${parts.length ? '\n' : ''}`;
}

function uniquePath(used: Set<string>, dir: string, title: string): string {
  const base = safeFileName(title);
  let p = `${dir}/${base}.md`;
  for (let i = 2; used.has(p.toLowerCase()); i++) p = `${dir}/${base} (${i}).md`;
  used.add(p.toLowerCase());
  return p;
}

export async function exportVault(): Promise<{ data: Uint8Array; notes: number; tasks: number; attachments: number }> {
  const [notes, folders, tasks, projects, attachments, backup] = await Promise.all([db.notes.toArray(), db.noteFolders.toArray(), db.tasks.toArray(), db.projects.toArray(), db.noteAttachments.toArray(), createBackup({ attachments: 'vault' })]);
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const folderDir = (id: string | null): string => {
    const names: string[] = [];
    for (let f = id ? folderById.get(id) : undefined, guard = 0; f && guard < 50; f = f.parentId ? folderById.get(f.parentId) : undefined, guard++) names.unshift(safeFileName(f.name));
    return ['Notizen', ...names].join('/');
  };
  const used = new Set<string>();
  const files: Zippable = {};
  for (const n of notes) files[uniquePath(used, folderDir(n.folderId), n.title || 'Ohne Titel')] = strToU8(noteToMarkdownFile(n));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  for (const t of tasks) files[uniquePath(used, 'Aufgaben', t.title)] = strToU8(taskToMarkdownFile(t, t.projectId ? projectName.get(t.projectId) : undefined));
  // Stored, not deflated: photos are already compressed.
  for (const a of attachments) files[`${ATTACHMENT_DIR}/${a.id}`] = [a.data, { level: 0 }];
  files[BACKUP_PATH] = strToU8(JSON.stringify(backup, null, 1));
  files['.aline/LIESMICH.md'] = strToU8(
    '# Aline-Export\n\nDieser Ordner kann direkt in Obsidian als Vault geöffnet werden.\n\n- `Notizen/` – eine Markdown-Datei pro Notiz (Eigenschaften im YAML-Kopf)\n- `Aufgaben/` – eine Datei pro Aufgabe\n- `Anhänge/` – Fotos und Skizzen aus Notizen (eingebettet als `![[Datei]]`)\n- `.aline/aline-backup.json` – die vollständige Sicherung aller Aline-Daten (Gewohnheiten, Finanzen, Einstellungen …)\n\nIn Aline unter Einstellungen → Sicherung & Daten lässt sich diese ZIP-Datei wieder vollständig einlesen.\n',
  );
  return { data: zipSync(files, { level: 6 }), notes: notes.length, tasks: tasks.length, attachments: attachments.length };
}

export const vaultFileName = () => `aline-export-${new Date().toISOString().slice(0, 10)}.zip`;

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

interface ParsedMd {
  path: string[]; // folder segments
  title: string;
  meta: Record<string, unknown>;
  body: string;
}

export function parseMarkdownFile(path: string, text: string): ParsedMd {
  const segs = path.replace(/\\/g, '/').split('/').filter(Boolean);
  const file = segs.pop() ?? 'Ohne Titel.md';
  let meta: Record<string, unknown> = {};
  let body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(body);
  if (m) {
    try {
      const y = YAML.parse(m[1]!);
      if (y && typeof y === 'object' && !Array.isArray(y)) meta = y as Record<string, unknown>;
      body = body.slice(m[0].length).replace(/^\n/, '');
    } catch {
      /* invalid YAML: keep the whole text as body */
    }
  }
  return { path: segs, title: file.replace(/\.md$/i, ''), meta, body };
}

export type ImportPlan =
  | { kind: 'backup'; report: ValidationReport & { fileName: string } }
  | { kind: 'markdown'; notes: ParsedMd[]; tasks: ParsedMd[]; skipped: number; fileName: string; attachments: { name: string; data: Uint8Array }[] };

/** Reads a file's bytes (FileReader fallback for older Safari versions and test environments). */
function readBytes(f: Blob): Promise<Uint8Array> {
  if (typeof f.arrayBuffer === 'function') return f.arrayBuffer().then((b) => new Uint8Array(b));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(f);
  });
}

const readText = async (f: Blob) => strFromU8(await readBytes(f));

const isTaskFile = (p: ParsedMd) => String(p.meta.typ ?? '').toLowerCase() === 'aufgabe';

/** Reads a selection (ZIP, JSON or .md files) and returns what an import would do. Nothing is changed yet. */
export async function planImport(files: File[]): Promise<ImportPlan> {
  if (files.length === 1 && /\.json$/i.test(files[0]!.name)) return { kind: 'backup', report: { ...validateBackup(await readText(files[0]!)), fileName: files[0]!.name } };
  const md: { path: string; text: string }[] = [];
  const images: { path: string; data: Uint8Array }[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const entries = unzipSync(await readBytes(f));
      if (entries[BACKUP_PATH]) {
        const report = validateBackup(strFromU8(entries[BACKUP_PATH]));
        if (report.ok && report.data) addVaultAttachments(report.data, report.counts, entries);
        return { kind: 'backup', report: { ...report, fileName: f.name } };
      }
      for (const [p, data] of Object.entries(entries)) {
        if (p.split('/').some((s) => s.startsWith('.'))) continue; // skip .obsidian, .trash …
        if (/\.md$/i.test(p)) md.push({ path: p, text: strFromU8(data) });
        else if (isImageFileName(p)) images.push({ path: p, data });
      }
    } else if (/\.md$/i.test(f.name)) md.push({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, text: await readText(f) });
  }
  const parsed = md.map((x) => parseMarkdownFile(x.path, x.text));
  // A common top-level folder (the vault name) is not a note folder.
  const top = parsed[0]?.path[0];
  if (top && parsed.length > 1 && parsed.every((p) => p.path[0] === top) && !['Notizen', 'Aufgaben'].includes(top)) parsed.forEach((p) => p.path.shift());
  const existingNotes = new Set((await db.notes.toCollection().primaryKeys()) as string[]);
  const existingTasks = new Set((await db.tasks.toCollection().primaryKeys()) as string[]);
  const notes: ParsedMd[] = [];
  const tasks: ParsedMd[] = [];
  let skipped = 0;
  for (const p of parsed) {
    const id = typeof p.meta['aline-id'] === 'string' ? p.meta['aline-id'] : null;
    if (isTaskFile(p)) {
      if (id && existingTasks.has(id)) skipped++;
      else tasks.push(p);
    } else if (id && existingNotes.has(id)) skipped++;
    else notes.push(p);
  }
  return { kind: 'markdown', notes, tasks, skipped, fileName: files.length === 1 ? files[0]!.name : `${files.length} Dateien`, attachments: referencedImages(notes, images) };
}

/** Images from the ZIP that the imported notes embed (`![[name]]`, resolved by file name like Obsidian). */
function referencedImages(notes: ParsedMd[], images: { path: string; data: Uint8Array }[]): { name: string; data: Uint8Array }[] {
  const wanted = new Set(notes.flatMap((n) => [...attachmentNames(n.body)]));
  if (!wanted.size) return [];
  const byName = new Map<string, Uint8Array>();
  const byLower = new Map<string, Uint8Array>();
  for (const img of images) {
    const base = attachmentBaseName(img.path);
    if (!byName.has(base)) byName.set(base, img.data);
    if (!byLower.has(base.toLowerCase())) byLower.set(base.toLowerCase(), img.data);
  }
  const out: { name: string; data: Uint8Array }[] = [];
  for (const name of wanted) {
    const data = byName.get(name) ?? byLower.get(name.toLowerCase());
    if (data) out.push({ name, data });
  }
  return out;
}

/** Aline vault ZIP: the attachment bytes are the files in `Anhänge/`, not part of the JSON. */
function addVaultAttachments(data: Record<string, Record<string, unknown>[]>, counts: Record<string, number>, entries: Record<string, Uint8Array>) {
  const rows = data.noteAttachments ?? [];
  const have = new Set(rows.map((r) => r.id as string));
  const ts = now();
  for (const [p, bytes] of Object.entries(entries)) {
    const segs = p.split('/');
    if (segs.length !== 2 || segs[0] !== ATTACHMENT_DIR || !isImageFileName(segs[1]!) || have.has(segs[1]!)) continue;
    have.add(segs[1]!);
    rows.push({ id: segs[1]!, mime: mimeForName(segs[1]!), data: bytes, size: bytes.byteLength, createdAt: ts } satisfies NoteAttachment as unknown as Record<string, unknown>);
  }
  data.noteAttachments = rows;
  counts.noteAttachments = rows.length;
}

const PRIORITY_FROM_DE: Record<string, Priority> = { niedrig: 'low', mittel: 'medium', hoch: 'high', dringend: 'urgent' };
const toMs = (v: unknown, fallback: number) => {
  const t = typeof v === 'string' || v instanceof Date ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : fallback;
};
const tagList = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : []).map((x) => String(x).replace(/^#/, '').trim()).filter(Boolean);

/**
 * Adds the planned attachments (identical existing files are reused; a different file with the
 * same name is stored under a new name and the imported notes are rewritten to it).
 */
async function importAttachments(list: { name: string; data: Uint8Array }[]): Promise<{ renames: Map<string, string>; added: number }> {
  const renames = new Map<string, string>();
  let added = 0;
  if (!list.length) return { renames, added };
  const taken = new Set((await db.noteAttachments.toCollection().primaryKeys()) as string[]);
  const ts = now();
  for (const a of list) {
    let name = safeAttachmentName(a.name);
    const existing = taken.has(name) ? await db.noteAttachments.get(name) : undefined;
    if (existing && sameBytes(existing.data, a.data)) {
      if (name !== a.name) renames.set(a.name, name);
      continue;
    }
    if (taken.has(name)) name = uniqueAttachmentName(name, (n) => taken.has(n));
    taken.add(name);
    await db.noteAttachments.add({ id: name, mime: mimeForName(name), data: a.data, size: a.data.byteLength, createdAt: ts });
    added++;
    if (name !== a.name) renames.set(a.name, name);
  }
  return { renames, added };
}

/** Adds the planned notes, tasks and attachments. Folders are created from the file paths. */
export async function applyMarkdownImport(plan: Extract<ImportPlan, { kind: 'markdown' }>): Promise<{ notes: number; tasks: number; attachments: number }> {
  const { renames, added } = await importAttachments(plan.attachments ?? []);
  const folders = await db.noteFolders.toArray();
  const folderCache = new Map<string, string>();
  const ensureFolder = async (segs: string[]): Promise<string | null> => {
    let parent: string | null = null;
    for (let i = 0; i < segs.length; i++) {
      const key = segs.slice(0, i + 1).join('/').toLowerCase();
      let id = folderCache.get(key);
      if (!id) {
        const name: string = segs[i]!;
        const found: NoteFolder | undefined = folders.find((f) => f.parentId === parent && f.name.toLowerCase() === name.toLowerCase());
        id = found?.id ?? (await createFolder(name, parent)).id;
        if (!found) folders.push({ id, name, parentId: parent } as NoteFolder);
        folderCache.set(key, id);
      }
      parent = id;
    }
    return parent;
  };
  const ts = now();
  let notes = 0;
  for (const p of plan.notes) {
    const segs = p.path[0] === 'Notizen' ? p.path.slice(1) : p.path;
    const folderId = await ensureFolder(segs);
    const properties: NoteProperties = normaliseProperties(Object.fromEntries(Object.entries(p.meta).filter(([k]) => !RESERVED.includes(k))));
    const id = typeof p.meta['aline-id'] === 'string' ? p.meta['aline-id'] : uuid();
    await db.notes.add({
      id,
      title: p.title.slice(0, 500),
      folderId,
      tags: tagList(p.meta.tags),
      pinned: p.meta.angeheftet === true,
      favorite: p.meta.favorit === true,
      archived: p.meta.archiviert === true,
      ...(parseNoteColor(p.meta.farbe) ? { color: parseNoteColor(p.meta.farbe) } : {}),
      body: renameAttachmentRefs(p.body, renames),
      properties,
      rev: 1,
      createdAt: toMs(p.meta.erstellt, ts),
      updatedAt: toMs(p.meta['geändert'], ts),
    } satisfies Note);
    notes++;
  }
  let tasks = 0;
  for (const p of plan.tasks) {
    const lines = p.body.split('\n');
    const checklist = lines.filter((l) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l)).map((l) => ({ id: uuid(), text: l.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, ''), done: /\[[xX]\]/.test(l) }));
    const description = lines.filter((l) => !/^\s*[-*+]\s+\[[ xX]\]\s+/.test(l)).join('\n').trim();
    const due = typeof p.meta['fällig'] === 'string' && isDateKey(p.meta['fällig']) ? p.meta['fällig'] : undefined;
    const done = String(p.meta.status ?? '').toLowerCase() === 'erledigt';
    await db.tasks.add({
      id: typeof p.meta['aline-id'] === 'string' ? p.meta['aline-id'] : uuid(),
      title: p.title,
      description,
      status: done ? 'done' : 'open',
      priority: PRIORITY_FROM_DE[String(p.meta['priorität'] ?? '').toLowerCase()] ?? 'medium',
      ...(due ? { dueDate: due } : {}),
      ...(due && typeof p.meta.uhrzeit === 'string' && /^\d{2}:\d{2}$/.test(p.meta.uhrzeit) ? { dueTime: p.meta.uhrzeit } : {}),
      projectId: null,
      tags: tagList(p.meta.tags),
      checklist,
      order: ts,
      ...(done ? { completedAt: toMs(p.meta['erledigt am'], ts) } : {}),
      createdAt: toMs(p.meta.erstellt, ts),
      updatedAt: ts,
    } satisfies Task);
    tasks++;
  }
  await rebuildWikiLinks();
  return { notes, tasks, attachments: added };
}
