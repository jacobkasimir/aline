/**
 * Live preview analysis (Obsidian "Live Preview"): which Markdown markup is styled, hidden or
 * replaced by a widget. Pure: works on an EditorState and its syntax tree, no DOM, so it can be
 * unit-tested. The view plugin (livePreviewPlugin.ts) turns the items into decorations.
 *
 * Rule: lines touched by the selection (while the editor has focus) are "revealed" and keep
 * their raw markup; everywhere else the markup is hidden and the formatting shown.
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { attachmentBaseName, isImageFileName } from '../../../domain/markdown';
import { CALLOUT_LABEL } from './callouts';

export type PreviewItem =
  /** Class on a whole line (`at` is the line start). */
  | { type: 'line'; at: number; cls: string }
  /** Styled text range. `href` for Markdown links/URLs, `wiki` for `[[links]]` (target as written). */
  | { type: 'mark'; from: number; to: number; cls: string; href?: string; wiki?: string }
  /** Markup that is hidden. */
  | { type: 'hide'; from: number; to: number }
  | { type: 'bullet'; from: number; to: number }
  /** `- [ ]` replaced by a checkbox. `box` is the offset of the character between the brackets. */
  | { type: 'task'; from: number; to: number; checked: boolean; box: number }
  | { type: 'hr'; from: number; to: number }
  /** Image embed. `replace`: the source is hidden (otherwise the image follows the raw source at `to`). */
  | { type: 'image'; from: number; to: number; name: string; width?: number; replace: boolean }
  /** `[!kind]` of a callout without own title, shown as its default label. */
  | { type: 'label'; from: number; to: number; text: string };

export type Range = { from: number; to: number };

/** Line numbers touched by the selection; empty when the editor is not focused (all rendered). */
export function revealedLines(state: EditorState, focused: boolean): Set<number> {
  const out = new Set<number>();
  if (!focused) return out;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

const INLINE_STYLE: Record<string, [cls: string, mark: string]> = {
  Emphasis: ['cm-md-em', 'EmphasisMark'],
  StrongEmphasis: ['cm-md-strong', 'EmphasisMark'],
  Strikethrough: ['cm-md-strike', 'StrikethroughMark'],
  Highlight: ['cm-md-highlight', 'HighlightMark'],
  InlineCode: ['cm-md-code', 'CodeMark'],
};

const CALLOUT = /^\[!(\w+)\]([+-]?)[ \t]*(.*)$/;

/** Decoration items for the given ranges (default: the whole document), unsorted. */
export function collectPreview(state: EditorState, reveal: ReadonlySet<number>, ranges: readonly Range[] = [{ from: 0, to: state.doc.length }]): PreviewItem[] {
  const doc = state.doc;
  const items: PreviewItem[] = [];
  const text = (from: number, to: number) => doc.sliceString(from, to);
  const active = (from: number, to = from) => {
    if (!reveal.size) return false;
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (reveal.has(n)) return true;
    return false;
  };
  const hide = (from: number, to: number) => { if (to > from) items.push({ type: 'hide', from, to }); };
  /** End of the spaces/tabs following `pos` (at most `max`). */
  const skipSpace = (pos: number, max = Infinity) => {
    const line = doc.lineAt(pos);
    let p = pos;
    while (p < line.to && p - pos < max && (text(p, p + 1) === ' ' || text(p, p + 1) === '\t')) p++;
    return p;
  };
  const lineClasses = (node: SyntaxNode, range: Range, cls: (lineNo: number, first: boolean, last: boolean) => string) => {
    const first = doc.lineAt(node.from).number;
    const last = doc.lineAt(node.to).number;
    const a = Math.max(first, doc.lineAt(range.from).number);
    const b = Math.min(last, doc.lineAt(range.to).number);
    for (let n = a; n <= b; n++) items.push({ type: 'line', at: doc.line(n).from, cls: cls(n, n === first, n === last) });
  };

  for (const range of ranges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter: (ref) => {
        const node = ref.node;
        const name = node.name;
        const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          const level = heading[2]!;
          if (heading[1] === 'ATX') {
            items.push({ type: 'line', at: doc.lineAt(node.from).from, cls: `cm-md-h cm-md-h${level}` });
            if (!active(node.from)) {
              for (let m = node.firstChild; m; m = m.nextSibling) {
                if (m.name !== 'HeaderMark') continue;
                if (m.from === node.from) hide(m.from, skipSpace(m.to));
                else {
                  // Closing `##`: hide it with the spaces before it.
                  let s = m.from;
                  while (s > node.from && /[ \t]/.test(text(s - 1, s))) s--;
                  hide(s, m.to);
                }
              }
            }
          } else {
            const mark = node.lastChild;
            lineClasses(node, range, (n) => (mark && n === doc.lineAt(mark.from).number ? 'cm-md-setext-mark' : `cm-md-h cm-md-h${level}`));
          }
          return;
        }
        const inline = INLINE_STYLE[name];
        if (inline) {
          items.push({ type: 'mark', from: node.from, to: node.to, cls: inline[0] });
          if (!active(node.from, node.to)) for (let m = node.firstChild; m; m = m.nextSibling) if (m.name === inline[1]) hide(m.from, m.to);
          return name === 'InlineCode' ? false : undefined;
        }
        switch (name) {
          case 'FencedCode':
          case 'CodeBlock': {
            lineClasses(node, range, (_n, first, last) => `cm-md-codeblock${name === 'FencedCode' && first ? ' cm-md-codeblock-first' : ''}${name === 'FencedCode' && last ? ' cm-md-codeblock-last' : ''}`);
            for (let m = node.firstChild; m; m = m.nextSibling) if (m.name === 'CodeMark' || m.name === 'CodeInfo') items.push({ type: 'mark', from: m.from, to: m.to, cls: 'cm-md-fence' });
            return false;
          }
          case 'Blockquote': {
            if (node.parent?.name === 'Blockquote') return; // Nested quote: styled by the outer one.
            const firstLine = doc.lineAt(node.from);
            const afterMark = text(firstLine.from, firstLine.to).replace(/^[ \t]*>[ \t]?/, '');
            const callout = CALLOUT.exec(afterMark);
            const kind = callout?.[1]!.toLowerCase();
            lineClasses(node, range, (_n, first, last) => (kind ? `cm-md-callout cm-md-callout-${kind}${first ? ' cm-md-callout-title' : ''}${last ? ' cm-md-quote-last' : ''}` : `cm-md-quote${first ? ' cm-md-quote-first' : ''}${last ? ' cm-md-quote-last' : ''}`));
            if (callout && !active(firstLine.from) && firstLine.from >= range.from && firstLine.from <= range.to) {
              const markFrom = firstLine.to - afterMark.length;
              const markTo = markFrom + `[!${callout[1]}]${callout[2]}`.length;
              const title = callout[3]!.trim();
              if (title) hide(markFrom, skipSpace(markTo));
              else items.push({ type: 'label', from: markFrom, to: skipSpace(markTo), text: CALLOUT_LABEL[kind!] ?? callout[1]! });
            }
            return;
          }
          case 'QuoteMark':
            if (!active(node.from)) hide(node.from, skipSpace(node.to, 1));
            return;
          case 'HorizontalRule':
            items.push({ type: 'line', at: doc.lineAt(node.from).from, cls: 'cm-md-hr-line' });
            if (!active(node.from)) items.push({ type: 'hr', from: node.from, to: node.to });
            return false;
          case 'ListMark': {
            const item = node.parent;
            const task = item?.getChild('Task');
            const marker = task?.getChild('TaskMarker');
            const isActive = active(node.from);
            if (task && marker) {
              const checked = /x/i.test(text(marker.from, marker.to));
              if (checked) items.push({ type: 'mark', from: marker.to, to: task.to, cls: 'cm-md-task-done' });
              if (!isActive) items.push({ type: 'task', from: node.from, to: skipSpace(marker.to, 1), checked, box: marker.from + 1 });
            } else if (item?.parent?.name === 'BulletList') {
              if (!isActive) items.push({ type: 'bullet', from: node.from, to: node.to });
            } else items.push({ type: 'mark', from: node.from, to: node.to, cls: 'cm-md-list-num' });
            return;
          }
          case 'Link': {
            const marks = node.getChildren('LinkMark');
            const close = marks.find((m) => text(m.from, m.to) === ']');
            const paren = marks.find((m) => text(m.from, m.to) === '(');
            if (!close || !paren) return; // `[x]` / reference link without URL: leave as written.
            const url = node.getChild('URL');
            items.push({ type: 'mark', from: node.from + 1, to: close.from, cls: 'cm-md-link', href: url ? text(url.from, url.to) : '' });
            if (!active(node.from, node.to)) {
              hide(node.from, node.from + 1);
              hide(close.from, node.to);
            }
            return;
          }
          case 'Autolink': {
            const url = node.getChild('URL');
            if (!url) return false;
            items.push({ type: 'mark', from: url.from, to: url.to, cls: 'cm-md-link', href: text(url.from, url.to) });
            if (!active(node.from)) {
              hide(node.from, url.from);
              hide(url.to, node.to);
            }
            return false;
          }
          case 'URL':
            if (node.parent?.name !== 'Link' && node.parent?.name !== 'Image') items.push({ type: 'mark', from: node.from, to: node.to, cls: 'cm-md-link', href: text(node.from, node.to) });
            return;
          case 'Image':
            items.push({ type: 'mark', from: node.from, to: node.to, cls: 'cm-md-meta' });
            return false;
          case 'WikiLink':
          case 'Embed': {
            const open = node.from + (name === 'Embed' ? 3 : 2);
            const inner = text(open, node.to - 2);
            const bar = inner.indexOf('|');
            const raw = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
            const target = raw.split('#')[0]!.trim();
            const isActive = active(node.from);
            if (name === 'Embed' && isImageFileName(target)) {
              const w = bar >= 0 ? Number.parseInt(inner.slice(bar + 1), 10) : NaN;
              const image = { type: 'image' as const, from: node.from, to: node.to, name: attachmentBaseName(target), ...(Number.isFinite(w) && w > 0 ? { width: w } : {}) };
              if (isActive) {
                items.push({ type: 'mark', from: node.from, to: node.to, cls: 'cm-md-meta' });
                items.push({ ...image, replace: false });
              } else items.push({ ...image, replace: true });
              return false;
            }
            if (isActive) {
              items.push({ type: 'mark', from: open, to: node.to - 2, cls: 'cm-md-wikilink', wiki: raw });
            } else {
              const shownFrom = bar >= 0 ? open + bar + 1 : open;
              hide(node.from, shownFrom);
              hide(node.to - 2, node.to);
              if (node.to - 2 > shownFrom) items.push({ type: 'mark', from: shownFrom, to: node.to - 2, cls: 'cm-md-wikilink', wiki: raw });
            }
            return false;
          }
          case 'Escape':
            if (!active(node.from)) hide(node.from, node.from + 1);
            return false;
          case 'Table':
            lineClasses(node, range, () => 'cm-md-table');
            return false;
          case 'HTMLBlock':
          case 'HTMLTag':
          case 'Comment':
          case 'CommentBlock':
            items.push({ type: 'mark', from: node.from, to: node.to, cls: 'cm-md-meta' });
            return false;
          default:
            return;
        }
      },
    });
  }
  return items;
}
