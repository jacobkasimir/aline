/**
 * Toolbar / shortcut formatting as pure text edits (offsets in, TextEdit out), so the
 * editor can apply them as one undoable transaction.
 */
import { toggleChecklist, type TextEdit } from '../../../domain/markdown';

/** Length of the run of `ch` ending at `pos` (backwards) or starting at `pos` (forwards). */
function run(value: string, pos: number, ch: string, dir: -1 | 1): number {
  let n = 0;
  for (let p = dir < 0 ? pos - 1 : pos; p >= 0 && p < value.length && value[p] === ch; p += dir) n++;
  return n;
}

/** Does the run length match this marker (bold `**` vs italic `*`, which may combine as `***`)? */
function fits(len: number, marker: string): boolean {
  if (marker === '*') return len === 1 || len === 3;
  if (marker === '**') return len >= 2;
  return len === marker.length;
}

/**
 * Wraps the selection in `left`/`right` (bold, italic, code, `[[ ]]`) or removes the markers
 * when the selection is already wrapped. An empty selection inserts the pair with the caret inside.
 */
export function toggleWrap(value: string, a: number, b: number, left: string, right = left): TextEdit {
  const single = left === right && /^(\*{1,2}|`|~~|==)$/.test(left);
  const ch = left[0]!;
  // Markers just outside the selection: `**|text|**`.
  if (value.slice(a - left.length, a) === left && value.slice(b, b + right.length) === right && (!single || (fits(run(value, a, ch, -1), left) && fits(run(value, b, ch, 1), right)))) {
    return { from: a - left.length, to: b + right.length, insert: value.slice(a, b), selStart: a - left.length, selEnd: b - left.length };
  }
  // Markers inside the selection: `|**text**|`.
  const sel = value.slice(a, b);
  if (sel.length >= left.length + right.length && sel.startsWith(left) && sel.endsWith(right) && (!single || (fits(run(sel, 0, ch, 1), left) && fits(run(sel, sel.length, ch, -1), right)))) {
    const inner = sel.slice(left.length, sel.length - right.length);
    return { from: a, to: b, insert: inner, selStart: a, selEnd: a + inner.length };
  }
  return { from: a, to: b, insert: left + sel + right, selStart: a + left.length, selEnd: b + left.length };
}

/** Code: inline backticks, or a fenced block when the selection spans lines. */
export function toggleCode(value: string, a: number, b: number): TextEdit {
  const sel = value.slice(a, b);
  if (!sel.includes('\n')) return toggleWrap(value, a, b, '`');
  const fenced = /^```[^\n]*\n([\s\S]*)\n```$/.exec(sel);
  if (fenced) return { from: a, to: b, insert: fenced[1]!, selStart: a, selEnd: a + fenced[1]!.length };
  const before = a > 0 && value[a - 1] !== '\n' ? '\n' : '';
  const insert = `${before}\`\`\`\n${sel.replace(/\n$/, '')}\n\`\`\``;
  return { from: a, to: b, insert, selStart: a + before.length + 4, selEnd: a + before.length + 4 + sel.replace(/\n$/, '').length };
}

const HEADING = /^(#{1,6})[ \t]+/;
const BULLET = /^([ \t]*)[-*+][ \t]+(?!\[[ xX]\])/;
const ANY_LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;

function lineEdit(value: string, a: number, b: number, map: (lines: string[]) => string[]): TextEdit {
  const from = value.lastIndexOf('\n', a - 1) + 1;
  const endPos = b > a && value[b - 1] === '\n' ? b - 1 : b;
  let to = value.indexOf('\n', endPos);
  if (to < 0) to = value.length;
  const lines = value.slice(from, to).split('\n');
  const insert = map(lines).join('\n');
  if (lines.length === 1) {
    const delta = insert.length - (to - from);
    const caret = (p: number) => Math.max(from, Math.min(from + insert.length, p + delta));
    return { from, to, insert, selStart: caret(a), selEnd: caret(b) };
  }
  return { from, to, insert, selStart: from, selEnd: from + insert.length };
}

/** Heading button: `## ` on the selected lines, or plain text if they all are headings already. */
export function toggleHeading(value: string, a: number, b: number, level = 2): TextEdit {
  const prefix = `${'#'.repeat(level)} `;
  return lineEdit(value, a, b, (lines) => {
    const nonEmpty = lines.filter((l) => l.trim());
    const all = nonEmpty.length > 0 && nonEmpty.every((l) => HEADING.test(l));
    return lines.map((l) => (all ? l.replace(HEADING, '') : !l.trim() && lines.length > 1 ? l : prefix + l.replace(HEADING, '').replace(/^[ \t]+/, '')));
  });
}

/** List button: `- ` on the selected lines, or plain text if they all are bullet items already. */
export function toggleBulletList(value: string, a: number, b: number): TextEdit {
  return lineEdit(value, a, b, (lines) => {
    const nonEmpty = lines.filter((l) => l.trim());
    const all = nonEmpty.length > 0 && nonEmpty.every((l) => BULLET.test(l));
    return lines.map((l) => {
      if (all) return l.replace(BULLET, '$1');
      if (!l.trim() && lines.length > 1) return l;
      if (ANY_LIST.test(l)) return l.replace(ANY_LIST, '$1- ');
      return l.replace(/^([ \t]*)/, '$1- ');
    });
  });
}

/**
 * ⌘↩ (as in Obsidian): checks/unchecks the checklist item on the caret's line; a line that is
 * not a checklist item becomes one.
 */
export function toggleTaskDone(value: string, pos: number): TextEdit {
  const from = value.lastIndexOf('\n', pos - 1) + 1;
  let to = value.indexOf('\n', pos);
  if (to < 0) to = value.length;
  const m = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])\]/.exec(value.slice(from, to));
  if (!m) return toggleChecklist(value, pos, pos);
  const at = from + m[1]!.length;
  return { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ', selStart: pos, selEnd: pos };
}

const NUMBERED = /^([ \t]*)\d{1,9}[.)][ \t]+/;

/** Numbered list button: `1. `, `2. ` … on the selected lines, or plain text if they are numbered already. */
export function toggleNumberedList(value: string, a: number, b: number): TextEdit {
  return lineEdit(value, a, b, (lines) => {
    const nonEmpty = lines.filter((l) => l.trim());
    const all = nonEmpty.length > 0 && nonEmpty.every((l) => NUMBERED.test(l));
    let n = 0;
    return lines.map((l) => {
      if (all) return l.replace(NUMBERED, '$1');
      if (!l.trim() && lines.length > 1) return l;
      n++;
      if (ANY_LIST.test(l)) return l.replace(ANY_LIST, `$1${n}. `);
      return l.replace(/^([ \t]*)/, `$1${n}. `);
    });
  });
}

const QUOTE = /^[ \t]*>[ \t]?/;

/** Quote button: `> ` on the selected lines, or plain text if they all are quoted already. */
export function toggleQuote(value: string, a: number, b: number): TextEdit {
  return lineEdit(value, a, b, (lines) => {
    const nonEmpty = lines.filter((l) => l.trim());
    const all = nonEmpty.length > 0 && nonEmpty.every((l) => QUOTE.test(l));
    return lines.map((l) => (all ? l.replace(QUOTE, '') : `> ${l}`.replace(/^> $/, '>')));
  });
}

/** Replaces the caret's whole line prefix (heading, list, quote markers) with `prefix`. */
export function setLinePrefix(value: string, a: number, b: number, prefix: string): TextEdit {
  return lineEdit(value, a, b, (lines) => lines.map((l) => (!l.trim() && lines.length > 1 ? l : prefix + l.replace(HEADING, '').replace(QUOTE, '').replace(ANY_LIST, '').replace(/^[ \t]+/, ''))));
}
