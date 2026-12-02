/**
 * Markdown notes in the Obsidian convention. Pure functions, no DOM, no database.
 *
 * Wiki links: `[[Title]]`, `[[Title|Label]]`, `[[Title#Heading]]`, `[[Folder/Title]]`.
 * Links inside fenced code blocks and inline code are ignored, as in Obsidian.
 */
import type { NoteProperties, PropertyValue } from '../db/types';

export interface WikiLink {
  /** Target as written (may contain a folder path). */
  target: string;
  /** Last path segment, used for title lookup. */
  title: string;
  heading?: string;
  alias?: string;
  /** Offsets of the whole `[[…]]` in the source. */
  start: number;
  end: number;
}

const WIKILINK = /\[\[([^\]\n|#]+)(?:#([^\]\n|]*))?(?:\|([^\]\n]*))?\]\]/g;

/** Ranges of fenced code blocks and inline code spans, which never contain links. */
function codeRanges(md: string): [number, number][] {
  const out: [number, number][] = [];
  const fence = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm;
  for (const m of md.matchAll(fence)) out.push([m.index!, m.index! + m[0].length]);
  const inline = /`[^`\n]+`/g;
  for (const m of md.matchAll(inline)) if (!out.some(([a, b]) => m.index! >= a && m.index! < b)) out.push([m.index!, m.index! + m[0].length]);
  return out;
}

export function extractWikiLinks(md: string): WikiLink[] {
  const code = codeRanges(md);
  const links: WikiLink[] = [];
  for (const m of md.matchAll(WIKILINK)) {
    const start = m.index!;
    if (code.some(([a, b]) => start >= a && start < b)) continue;
    const target = m[1]!.trim();
    if (!target) continue;
    // `![[photo.jpg]]` embeds an attachment; it is not a link to a note.
    if (start > 0 && md[start - 1] === '!' && isImageFileName(target)) continue;
    const parts = target.split('/');
    links.push({
      target,
      title: parts[parts.length - 1]!.replace(/\.md$/i, '').trim(),
      ...(m[2]?.trim() ? { heading: m[2].trim() } : {}),
      ...(m[3]?.trim() ? { alias: m[3].trim() } : {}),
      start,
      end: start + m[0].length,
    });
  }
  return links;
}

const norm = (s: string) => s.trim().toLocaleLowerCase('de');

/** Rewrites links to `oldTitle` (any path form) so they point to `newTitle`. Keeps headings and labels. */
export function renameWikiLinks(md: string, oldTitle: string, newTitle: string): string {
  if (!oldTitle.trim() || norm(oldTitle) === norm(newTitle)) return md;
  const links = extractWikiLinks(md).filter((l) => norm(l.title) === norm(oldTitle));
  let out = md;
  for (const l of links.reverse()) {
    const prefix = l.target.includes('/') ? l.target.slice(0, l.target.lastIndexOf('/') + 1) : '';
    const replacement = `[[${prefix}${newTitle}${l.heading ? `#${l.heading}` : ''}${l.alias ? `|${l.alias}` : ''}]]`;
    out = out.slice(0, l.start) + replacement + out.slice(l.end);
  }
  return out;
}

/** Plain text for search, snippets and conflict previews. */
export function markdownPlainText(md: string): string {
  return md
    .replace(/^(```|~~~)[^\n]*$/gm, '')
    .replace(EMBED, (m: string, target: string) => (isImageFileName(target) ? '' : m))
    .replace(WIKILINK, (_m, target: string, _h, alias?: string) => alias?.trim() || target.split('/').pop()!.trim())
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`|==)/g, '')
    .replace(/\|/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Markdown task list items (`- [ ]` / `- [x]`) outside code, in order. */
export function taskCheckboxOffsets(md: string): { offset: number; checked: boolean }[] {
  const code = codeRanges(md);
  const out: { offset: number; checked: boolean }[] = [];
  for (const m of md.matchAll(/^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/gm)) {
    const offset = m.index! + m[1]!.length + 1;
    if (code.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    out.push({ offset, checked: m[2] !== ' ' });
  }
  return out;
}

/** Toggles the n-th task checkbox (as rendered in the preview). */
export function toggleTaskCheckbox(md: string, index: number): string {
  const box = taskCheckboxOffsets(md)[index];
  if (!box) return md;
  return md.slice(0, box.offset) + (box.checked ? ' ' : 'x') + md.slice(box.offset + 1);
}

/** Template variables as in Obsidian core templates: {{title}}, {{date}}, {{time}}. */
export function applyTemplateVariables(text: string, vars: { title: string; date: string; time: string }): string {
  return text.replace(/\{\{\s*(title|date|time)\s*\}\}/g, (_m, k: 'title' | 'date' | 'time') => vars[k]);
}

/** File name for a title (Obsidian forbids \ / : and link-breaking characters). */
export function safeFileName(title: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are invalid in file names
  const s = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return (s || 'Ohne Titel').slice(0, 120);
}

/** Normalises a property value coming from YAML or user input. */
export function normaliseProperty(v: unknown): PropertyValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, v.getUTCHours() || v.getUTCMinutes() ? 16 : 10);
  if (Array.isArray(v)) return v.map((x) => (x === null || x === undefined ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x))).filter((x) => x !== '');
  return JSON.stringify(v);
}

export function normaliseProperties(v: unknown): NoteProperties {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: NoteProperties = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const key = k.trim().slice(0, 100);
    if (key) out[key] = normaliseProperty(val);
  }
  return out;
}

export type PropertyKind = 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'list';

export function propertyKind(v: PropertyValue): PropertyKind {
  if (Array.isArray(v)) return 'list';
  if (typeof v === 'boolean') return 'checkbox';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return 'datetime';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return 'date';
  return 'text';
}

export function emptyValueFor(kind: PropertyKind): PropertyValue {
  switch (kind) {
    case 'number': return 0;
    case 'checkbox': return false;
    case 'list': return [];
    default: return '';
  }
}

export interface LinkTarget {
  type: 'note' | 'task';
  id: string;
}

/**
 * Resolves `[[…]]` targets like Obsidian resolves file names: a note with that title first,
 * otherwise a task with that title. The vault export puts tasks under `Aufgaben/`, so a
 * `[[Aufgaben/Title]]` link resolves to a task only. Case-insensitive.
 */
export function wikiResolver(notes: { id: string; title: string }[], tasks: { id: string; title: string }[]): (link: Pick<WikiLink, 'target' | 'title'>) => LinkTarget | null {
  const byNote = new Map<string, string>();
  const byTask = new Map<string, string>();
  for (const n of notes) if (n.title.trim() && !byNote.has(norm(n.title))) byNote.set(norm(n.title), n.id);
  for (const t of tasks) if (t.title.trim() && !byTask.has(norm(t.title))) byTask.set(norm(t.title), t.id);
  return (link) => {
    const key = norm(link.title);
    const taskOnly = /^aufgaben\//i.test(link.target.trim());
    if (!taskOnly && byNote.has(key)) return { type: 'note', id: byNote.get(key)! };
    if (byTask.has(key)) return { type: 'task', id: byTask.get(key)! };
    return null;
  };
}

// ---------------------------------------------------------------------------
// Attachments (Obsidian embeds: `![[bild-xyz.jpg]]`, optional size `![[bild.jpg|300]]`)
// ---------------------------------------------------------------------------

const EMBED = /!\[\[([^\]\n|#]+)(?:\|([^\]\n]*))?\]\]/g;
const IMAGE_EXT = /\.(?:jpe?g|png|gif|webp|avif|bmp|svg)$/i;

export const isImageFileName = (name: string) => IMAGE_EXT.test(name.trim());

/** Last path segment: Obsidian resolves `![[Ordner/bild.png]]` by file name. */
export const attachmentBaseName = (target: string) => target.trim().split('/').pop()!.trim();

export interface AttachmentRef {
  /** As written (may include a folder path). */
  target: string;
  /** File name, the attachment's key. */
  name: string;
  /** Display width in pixels (`|300`), if given. */
  width?: number;
  start: number;
  end: number;
}

/** Image embeds outside code, in document order. */
export function attachmentRefs(md: string): AttachmentRef[] {
  if (!md.includes('![[')) return [];
  const code = codeRanges(md);
  const out: AttachmentRef[] = [];
  for (const m of md.matchAll(EMBED)) {
    const start = m.index!;
    const target = m[1]!.trim();
    if (!isImageFileName(target) || code.some(([a, b]) => start >= a && start < b)) continue;
    const w = Number.parseInt(m[2] ?? '', 10);
    out.push({ target, name: attachmentBaseName(target), ...(Number.isFinite(w) && w > 0 ? { width: w } : {}), start, end: start + m[0].length });
  }
  return out;
}

export function attachmentNames(md: string): Set<string> {
  return new Set(attachmentRefs(md).map((r) => r.name));
}

export function firstAttachmentName(md: string): string | null {
  return attachmentRefs(md)[0]?.name ?? null;
}

/** Rewrites embeds after attachments got new file names (import collisions). Keeps the size suffix. */
export function renameAttachmentRefs(md: string, renames: Map<string, string>): string {
  if (!renames.size) return md;
  let out = md;
  for (const r of attachmentRefs(md).reverse()) {
    const next = renames.get(r.name);
    if (!next) continue;
    out = `${out.slice(0, r.start)}![[${next}${r.width ? `|${r.width}` : ''}]]${out.slice(r.end)}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lists and checklists (editor helpers, Apple-Notes-like behaviour)
// ---------------------------------------------------------------------------

/** Replace `from..to` with `insert`, then put the caret at `caret` (offsets in the old text, caret in the new). */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  /** Selection after the edit (in the new text). */
  selStart: number;
  selEnd: number;
}

export function applyTextEdit(text: string, e: TextEdit): string {
  return text.slice(0, e.from) + e.insert + text.slice(e.to);
}

/** `indent`, `marker` (`-`, `*`, `+`, `1.`, `1)`), `space`, optional task box `[ ]`/`[x]` + its trailing space. */
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?:\[([ xX])\](?:[ \t]+|$))?/;

const indentWidth = (ws: string) => [...ws].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);

export function isInCode(md: string, pos: number): boolean {
  return codeRanges(md).some(([a, b]) => pos > a && pos < b);
}

/**
 * Enter on a list line: continues the list (`- `, `1.` → `2.`, `- [ ]` → new open item).
 * Enter on an empty item ends the list (or outdents a nested item by one level).
 * Returns null when the default Enter should happen.
 */
export function listEnter(value: string, selStart: number, selEnd = selStart): TextEdit | null {
  if (selStart !== selEnd || isInCode(value, selStart)) return null;
  const pos = selStart;
  const lineStart = value.lastIndexOf('\n', pos - 1) + 1;
  let lineEnd = value.indexOf('\n', pos);
  if (lineEnd < 0) lineEnd = value.length;
  const line = value.slice(lineStart, lineEnd);
  const m = LIST_ITEM.exec(line);
  if (!m) return null;
  const prefixLen = m[0].length;
  if (pos - lineStart < prefixLen) return null; // caret inside the marker: plain newline
  const [, indent = '', marker = '-', space = ' ', box] = m;
  const isTask = box !== undefined;
  const content = line.slice(prefixLen);
  if (!content.trim()) {
    if (indent.length) {
      // Nested empty item: move it one level out (to the indent of the nearest shallower item above).
      const before = value.slice(0, lineStart).split('\n').reverse();
      let target = '';
      for (const l of before) {
        const p = LIST_ITEM.exec(l);
        if (!p) {
          if (!l.trim()) continue;
          break;
        }
        if (indentWidth(p[1] ?? '') < indentWidth(indent)) {
          target = p[1] ?? '';
          break;
        }
      }
      const insert = `${target}${marker}${space}${isTask ? '[ ] ' : ''}`;
      return { from: lineStart, to: lineEnd, insert, selStart: lineStart + insert.length, selEnd: lineStart + insert.length };
    }
    // Top-level empty item: end the list.
    return { from: lineStart, to: lineEnd, insert: '', selStart: lineStart, selEnd: lineStart };
  }
  const num = /^(\d+)([.)])$/.exec(marker);
  const nextMarker = num ? `${Number(num[1]) + 1}${num[2]}` : marker;
  const insert = `\n${indent}${nextMarker}${space}${isTask ? '[ ] ' : ''}`;
  // Whitespace before the caret would otherwise trail the finished item.
  const trimmedFrom = pos - (value.slice(lineStart + prefixLen, pos).length - value.slice(lineStart + prefixLen, pos).trimEnd().length);
  return { from: trimmedFrom, to: pos, insert, selStart: trimmedFrom + insert.length, selEnd: trimmedFrom + insert.length };
}

/**
 * Checklist button: turns the selected lines into open checklist items, or — if they all
 * are checklist items already — back into plain text (like Apple Notes).
 */
export function toggleChecklist(value: string, selStart: number, selEnd = selStart): TextEdit {
  const from = value.lastIndexOf('\n', selStart - 1) + 1;
  const endPos = selEnd > selStart && value[selEnd - 1] === '\n' ? selEnd - 1 : selEnd;
  let to = value.indexOf('\n', endPos);
  if (to < 0) to = value.length;
  const lines = value.slice(from, to).split('\n');
  const TASK = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]+|$)/;
  const nonEmpty = lines.filter((l) => l.trim());
  const allTasks = nonEmpty.length > 0 && nonEmpty.every((l) => TASK.test(l));
  const next = lines.map((l) => {
    if (allTasks) return l.replace(TASK, '$1');
    if (!l.trim() && lines.length > 1) return l;
    if (TASK.test(l)) return l;
    if (LIST_ITEM.test(l)) return l.replace(/^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+/, '$1- [ ] ');
    return l.replace(/^([ \t]*)/, '$1- [ ] ');
  });
  const insert = next.join('\n');
  if (lines.length === 1) {
    const delta = insert.length - (to - from);
    const min = from + /^[ \t]*/.exec(insert)![0].length;
    const caret = (p: number) => Math.max(min, Math.min(from + insert.length, p + delta));
    return { from, to, insert, selStart: caret(selStart), selEnd: caret(selEnd) };
  }
  return { from, to, insert, selStart: from, selEnd: from + insert.length };
}

/**
 * "Erledigte nach unten": in every list, checked items move below the open ones.
 * Order within both groups and nested sub-items (which move with their parent) are kept.
 */
export function moveCheckedToBottom(md: string): string {
  return sortListLines(md.split('\n')).join('\n');
}

function sortListLines(lines: string[]): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const f = /^[ \t]*(```|~~~)/.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[1] === fence) fence = null;
      i++;
      continue;
    }
    if (f) {
      fence = f[1]!;
      out.push(line);
      i++;
      continue;
    }
    const m = LIST_ITEM.exec(line);
    if (!m) {
      out.push(line);
      i++;
      continue;
    }
    const indent = indentWidth(m[1] ?? '');
    const items: { head: string; checked: boolean; children: string[] }[] = [];
    while (i < lines.length) {
      const mm = LIST_ITEM.exec(lines[i]!);
      if (!mm || indentWidth(mm[1] ?? '') !== indent) break;
      const item = { head: lines[i]!, checked: mm[4] === 'x' || mm[4] === 'X', children: [] as string[] };
      i++;
      while (i < lines.length && lines[i]!.trim() && indentWidth(/^[ \t]*/.exec(lines[i]!)![0]) > indent) item.children.push(lines[i++]!);
      items.push(item);
    }
    for (const it of [...items.filter((x) => !x.checked), ...items.filter((x) => x.checked)]) out.push(it.head, ...sortListLines(it.children));
  }
  return out;
}

/** Checks or unchecks every checklist item. */
export function setAllTasks(md: string, checked: boolean): string {
  let out = md;
  for (const b of taskCheckboxOffsets(md)) if (b.checked !== checked) out = out.slice(0, b.offset) + (checked ? 'x' : ' ') + out.slice(b.offset + 1);
  return out;
}

/** Plain text for sharing: title, then the Markdown body with image embeds as `[Bild: name]`. */
export function shareableText(title: string, body: string): string {
  let text = body;
  for (const r of attachmentRefs(body).reverse()) text = `${text.slice(0, r.start)}[Bild: ${r.name}]${text.slice(r.end)}`;
  return [title.trim(), text.trim()].filter(Boolean).join('\n\n');
}
