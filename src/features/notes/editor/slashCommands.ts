/**
 * The "/" menu (Notion, Obsidian): typing `/` at the start of a line or after a space offers
 * blocks to insert. Text commands are pure edits; picture, camera, sketch and link commands
 * are carried out by the editor.
 */
import type { TextEdit } from '../../../domain/markdown';
import { setLinePrefix } from './formatting';
import { insertTable } from './tables';

export type SlashId =
  | 'h1' | 'h2' | 'h3' | 'bullet' | 'numbered' | 'task' | 'quote' | 'callout' | 'toggle'
  | 'table' | 'divider' | 'code' | 'link' | 'image' | 'camera' | 'sketch' | 'date' | 'time';

export interface SlashCommand {
  id: SlashId;
  label: string;
  hint: string;
  keywords: string[];
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'h1', label: 'Überschrift 1', hint: '#', keywords: ['h1', 'titel', 'heading'] },
  { id: 'h2', label: 'Überschrift 2', hint: '##', keywords: ['h2', 'heading'] },
  { id: 'h3', label: 'Überschrift 3', hint: '###', keywords: ['h3', 'heading'] },
  { id: 'task', label: 'Checkliste', hint: '- [ ]', keywords: ['aufgabe', 'todo', 'häkchen', 'checkbox'] },
  { id: 'bullet', label: 'Aufzählung', hint: '-', keywords: ['liste', 'punkte', 'bullet'] },
  { id: 'numbered', label: 'Nummerierte Liste', hint: '1.', keywords: ['nummer', 'zahlen', 'liste', 'numbered'] },
  { id: 'table', label: 'Tabelle', hint: '| |', keywords: ['table', 'raster', 'spalten'] },
  { id: 'quote', label: 'Zitat', hint: '>', keywords: ['quote', 'blockquote'] },
  { id: 'callout', label: 'Hinweis-Box', hint: '[!note]', keywords: ['callout', 'info', 'box', 'notiz'] },
  { id: 'toggle', label: 'Einklappbarer Abschnitt', hint: '[!note]-', keywords: ['toggle', 'aufklappen', 'details', 'einklappen'] },
  { id: 'divider', label: 'Trennlinie', hint: '---', keywords: ['linie', 'divider', 'hr', 'trenner'] },
  { id: 'code', label: 'Codeblock', hint: '```', keywords: ['code', 'programm'] },
  { id: 'link', label: 'Link zu Notiz oder Aufgabe', hint: '[[ ]]', keywords: ['verknüpfung', 'verlinken', 'wiki', 'notiz', 'seite'] },
  { id: 'image', label: 'Bild', hint: '', keywords: ['foto', 'image', 'datei'] },
  { id: 'camera', label: 'Foto aufnehmen', hint: '', keywords: ['kamera', 'camera', 'scan'] },
  { id: 'sketch', label: 'Skizze', hint: '', keywords: ['zeichnen', 'zeichnung', 'drawing'] },
  { id: 'date', label: 'Heutiges Datum', hint: '', keywords: ['datum', 'heute', 'date'] },
  { id: 'time', label: 'Uhrzeit', hint: '', keywords: ['zeit', 'jetzt', 'time'] },
];

/** Commands the editor itself carries out (they open a picker or need the device). */
export const ACTION_COMMANDS: ReadonlySet<SlashId> = new Set<SlashId>(['link', 'image', 'camera', 'sketch']);

const norm = (s: string) => s.toLocaleLowerCase('de');

/** Commands matching what was typed after `/`, best matches first. */
export function slashMatches(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  const q = norm(query.trim());
  if (!q) return [...commands];
  const score = (c: SlashCommand) => {
    const words = [c.label, ...c.keywords].map(norm);
    if (words.some((w) => w.startsWith(q))) return 2;
    if (words.some((w) => w.includes(q)) || norm(c.label).split(/\s+/).some((w) => w.startsWith(q))) return 1;
    return 0;
  };
  return commands.map((c) => ({ c, s: score(c) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c);
}

/** Minimal edit turning `before` into `after`, with the selection given in `after`'s offsets. */
export function diffEdit(before: string, after: string, selStart: number, selEnd = selStart): TextEdit {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endA = before.length;
  let endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: after.slice(start, endB), selStart, selEnd };
}

/** Puts `block` on its own line(s) at `pos` (replacing an empty line), caret at `caret` within it. */
function insertBlock(value: string, pos: number, block: string, caret: number): { text: string; sel: number } {
  const lineStart = value.lastIndexOf('\n', pos - 1) + 1;
  let lineEnd = value.indexOf('\n', pos);
  if (lineEnd < 0) lineEnd = value.length;
  const empty = !value.slice(lineStart, lineEnd).trim();
  const from = empty ? lineStart : lineEnd;
  // A blank line after text keeps `---` from turning the text above into a heading.
  const prev = value.slice(0, from);
  const before = !prev || prev.endsWith('\n\n') ? '' : prev.endsWith('\n') ? '\n' : '\n\n';
  const rest = value.slice(lineEnd);
  const after = rest.startsWith('\n') ? '' : '\n';
  return { text: value.slice(0, from) + before + block + after + rest, sel: from + before.length + caret };
}

const lineOf = (value: string, pos: number) => {
  const from = value.lastIndexOf('\n', pos - 1) + 1;
  let to = value.indexOf('\n', pos);
  if (to < 0) to = value.length;
  return { from, to, text: value.slice(from, to) };
};

/**
 * Applies a text command. `from`–`to` is the typed `/query`, which is removed. Returns null for
 * the action commands, which the editor handles.
 */
export function applySlash(value: string, from: number, to: number, id: SlashId, now: Date = new Date(), locale = 'de-DE'): TextEdit | null {
  if (ACTION_COMMANDS.has(id)) return null;
  const v = value.slice(0, from) + value.slice(to);
  const pos = from;
  const fromEdit = (e: TextEdit) => {
    const text = v.slice(0, e.from) + e.insert + v.slice(e.to);
    return diffEdit(value, text, e.selStart, e.selEnd);
  };
  const prefix = (p: string) => fromEdit(setLinePrefix(v, pos, pos, p));
  switch (id) {
    case 'h1': return prefix('# ');
    case 'h2': return prefix('## ');
    case 'h3': return prefix('### ');
    case 'bullet': return prefix('- ');
    case 'numbered': return prefix('1. ');
    case 'task': return prefix('- [ ] ');
    case 'quote': return prefix('> ');
    case 'callout':
    case 'toggle': {
      const line = lineOf(v, pos);
      const rest = line.text.trim();
      const head = id === 'callout' ? '> [!note]' : `> [!note]- ${rest || 'Abschnitt'}`;
      const body = id === 'callout' ? `> ${rest}` : '> ';
      const text = `${v.slice(0, line.from)}${head}\n${body}${v.slice(line.to)}`;
      const caret = line.from + head.length + 1 + body.length;
      return diffEdit(value, text, caret);
    }
    case 'table': return fromEdit(insertTable(v, pos));
    case 'divider': {
      const r = insertBlock(v, pos, '---\n', 4);
      return diffEdit(value, r.text, r.sel);
    }
    case 'code': {
      const r = insertBlock(v, pos, '```\n\n```', 4);
      return diffEdit(value, r.text, r.sel);
    }
    case 'date':
    case 'time': {
      const s = id === 'date'
        ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(now)
        : new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(now);
      const text = v.slice(0, pos) + s + v.slice(pos);
      return diffEdit(value, text, pos + s.length);
    }
    default:
      return null;
  }
}
