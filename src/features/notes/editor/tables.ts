/**
 * Markdown tables (GFM pipe tables) as pure text edits: insert a table, add or remove rows and
 * columns, move between cells with Tab. Every edit re-aligns the pipes so the source stays
 * readable, as in Obsidian.
 */
import type { TextEdit } from '../../../domain/markdown';

type Align = 'left' | 'center' | 'right' | null;

export interface TableInfo {
  /** Offsets of the whole table (first line start … last line end). */
  from: number;
  to: number;
  /** Header row, then body rows (the separator line is not included). */
  rows: string[][];
  aligns: Align[];
  /** Row of the caret in `rows` (0 = header); the separator line counts as the header. */
  row: number;
  col: number;
}

const isTableLine = (l: string) => /^\s*\|/.test(l);
const SEPARATOR_CELL = /^\s*:?-{1,}:?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '\\|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function alignOf(cell: string): Align {
  const c = cell.trim();
  const l = c.startsWith(':');
  const r = c.endsWith(':');
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
}

/** Index of the cell (column) that `offset` within `line` falls into. */
function cellIndexAt(line: string, offset: number): number {
  const lead = line.length - line.trimStart().length;
  let col = -1;
  for (let i = 0; i < Math.min(offset, line.length); i++) {
    if (line[i] === '\\') { i++; continue; }
    if (line[i] === '|') col++;
  }
  return Math.max(0, line.trimStart().startsWith('|') || offset <= lead ? col : col + 1);
}

/** The table around `pos`, if the caret is in one (needs header and separator line). */
export function tableAt(value: string, pos: number): TableInfo | null {
  const lineStart = value.lastIndexOf('\n', pos - 1) + 1;
  let lineEnd = value.indexOf('\n', pos);
  if (lineEnd < 0) lineEnd = value.length;
  if (!isTableLine(value.slice(lineStart, lineEnd))) return null;
  let from = lineStart;
  while (from > 0) {
    const prevStart = value.lastIndexOf('\n', from - 2) + 1;
    if (!isTableLine(value.slice(prevStart, from - 1))) break;
    from = prevStart;
  }
  let to = lineEnd;
  while (to < value.length) {
    let nextEnd = value.indexOf('\n', to + 1);
    if (nextEnd < 0) nextEnd = value.length;
    if (!isTableLine(value.slice(to + 1, nextEnd))) break;
    to = nextEnd;
  }
  const lines = value.slice(from, to).split('\n');
  if (lines.length < 2) return null;
  const sep = splitRow(lines[1]!);
  if (!sep.every((c) => SEPARATOR_CELL.test(c))) return null;
  const rows = [lines[0]!, ...lines.slice(2)].map(splitRow);
  const width = Math.max(sep.length, ...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array<string>(width - r.length).fill('')];
  const caretLine = value.slice(from, lineStart).split('\n').length - 1;
  const lineText = lines[caretLine]!;
  return {
    from,
    to,
    rows: rows.map(pad),
    aligns: pad(sep).map((c) => (c ? alignOf(c) : null)),
    row: caretLine <= 1 ? 0 : caretLine - 1,
    col: Math.min(width - 1, cellIndexAt(lineText, pos - lineStart)),
  };
}

/** Display width: one column per code point (good enough for aligning the source). */
const width = (s: string) => [...s].length;

/** Aligned Markdown for the table, plus the offset of each cell's text (relative to the start). */
export function renderTable(rows: string[][], aligns: Align[]): { text: string; cells: number[][] } {
  const cols = Math.max(1, aligns.length, ...rows.map((r) => r.length));
  const w = Array.from({ length: cols }, (_, c) => Math.max(3, ...rows.map((r) => width(r[c] ?? ''))));
  const cells: number[][] = [];
  const lines: string[] = [];
  let offset = 0;
  const line = (r: string[], ri: number | null) => {
    let s = '|';
    const starts: number[] = [];
    for (let c = 0; c < cols; c++) {
      s += ' ';
      starts.push(offset + s.length);
      const v = r[c] ?? '';
      s += v + ' '.repeat(w[c]! - width(v)) + ' |';
    }
    if (ri !== null) cells[ri] = starts;
    lines.push(s);
    offset += s.length + 1;
  };
  line(rows[0] ?? [], 0);
  const sep = '|' + w.map((n, c) => {
    const a = aligns[c] ?? null;
    const dashes = '-'.repeat(n);
    return ` ${a === 'center' ? `:${dashes.slice(2)}:` : a === 'right' ? `${dashes.slice(1)}:` : a === 'left' ? `:${dashes.slice(1)}` : dashes} |`;
  }).join('');
  lines.push(sep);
  offset += sep.length + 1;
  rows.slice(1).forEach((r, i) => line(r, i + 1));
  return { text: lines.join('\n'), cells };
}

function rewrite(t: TableInfo, rows: string[][], aligns: Align[], row: number, col: number): TextEdit {
  const { text, cells } = renderTable(rows, aligns);
  const r = Math.max(0, Math.min(row, rows.length - 1));
  const c = Math.max(0, Math.min(col, aligns.length - 1));
  const start = t.from + cells[r]![c]!;
  const len = width(rows[r]?.[c] ?? '');
  // Select the cell's text, so typing replaces it (as Tab does in a spreadsheet).
  return { from: t.from, to: t.to, insert: text, selStart: start, selEnd: start + len };
}

/** A new table (header + `bodyRows` empty rows) on its own lines at `pos`. */
export function insertTable(value: string, pos: number, cols = 3, bodyRows = 2): TextEdit {
  const rows = [Array.from({ length: cols }, (_, i) => `Spalte ${i + 1}`), ...Array.from({ length: bodyRows }, () => Array<string>(cols).fill(''))];
  const { text } = renderTable(rows, Array<Align>(cols).fill(null));
  const lineStart = value.lastIndexOf('\n', pos - 1) + 1;
  let lineEnd = value.indexOf('\n', pos);
  if (lineEnd < 0) lineEnd = value.length;
  // An empty line is replaced; after text, the table goes below the caret's line.
  const empty = !value.slice(lineStart, lineEnd).trim();
  const from = empty ? lineStart : lineEnd;
  const to = lineEnd;
  const prev = value.slice(0, from);
  const rest = value.slice(to);
  // Keep one blank line around the table so it is not glued to a paragraph.
  const before = !prev ? '' : prev.endsWith('\n\n') ? '' : prev.endsWith('\n') ? '\n' : '\n\n';
  const after = !rest ? '\n' : rest.startsWith('\n\n') ? '' : rest.startsWith('\n') ? '\n' : '\n\n';
  const insert = before + text + after;
  const headerStart = from + before.length + 2;
  return { from, to, insert, selStart: headerStart, selEnd: headerStart + 'Spalte 1'.length };
}

export function tableAddRow(value: string, pos: number): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t) return null;
  const rows = t.rows.map((r) => [...r]);
  rows.splice(t.row + 1, 0, Array<string>(t.aligns.length).fill(''));
  return rewrite(t, rows, t.aligns, t.row + 1, 0);
}

export function tableAddColumn(value: string, pos: number): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t) return null;
  const rows = t.rows.map((r, i) => { const n = [...r]; n.splice(t.col + 1, 0, i === 0 ? `Spalte ${r.length + 1}` : ''); return n; });
  const aligns = [...t.aligns];
  aligns.splice(t.col + 1, 0, null);
  return rewrite(t, rows, aligns, t.row, t.col + 1);
}

export function tableDeleteRow(value: string, pos: number): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t || t.row === 0) return null; // The header row stays; delete the table as text instead.
  const rows = t.rows.filter((_, i) => i !== t.row);
  return rewrite(t, rows, t.aligns, Math.min(t.row, rows.length - 1), t.col);
}

export function tableDeleteColumn(value: string, pos: number): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t || t.aligns.length <= 1) return null;
  const rows = t.rows.map((r) => r.filter((_, i) => i !== t.col));
  const aligns = t.aligns.filter((_, i) => i !== t.col);
  return rewrite(t, rows, aligns, t.row, Math.min(t.col, aligns.length - 1));
}

/** Tab / Shift-Tab: next or previous cell; Tab in the last cell adds a row. */
export function tableMove(value: string, pos: number, dir: 1 | -1): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t) return null;
  const cols = t.aligns.length;
  let row = t.row;
  let col = t.col + dir;
  if (col >= cols) { col = 0; row++; }
  if (col < 0) { col = cols - 1; row--; }
  if (row < 0) return rewrite(t, t.rows, t.aligns, 0, 0);
  const rows = t.rows.map((r) => [...r]);
  if (row >= rows.length) rows.push(Array<string>(cols).fill(''));
  return rewrite(t, rows, t.aligns, row, col);
}

/** Re-aligns the table under the caret without changing its content. */
export function tableFormat(value: string, pos: number): TextEdit | null {
  const t = tableAt(value, pos);
  if (!t) return null;
  return rewrite(t, t.rows, t.aligns, t.row, t.col);
}
