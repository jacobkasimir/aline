/**
 * Folding (Obsidian: collapse a heading's section) and in-note search (⌘F), both in German.
 */
import { codeFolding, foldGutter, foldKeymap, foldService, syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { search, searchKeymap } from '@codemirror/search';

const HEADING = /^ATXHeading(\d)$/;

/** A heading folds everything up to the next heading of the same or a higher level. */
const headingSections = foldService.of((state, lineStart, lineEnd) => {
  const tree = syntaxTree(state);
  let level = 0;
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.from === lineStart) {
      const m = HEADING.exec(n.name);
      if (m) level = Number(m[1]);
      break;
    }
    if (n.from > lineStart) break;
  }
  if (!level) return null;
  let end = state.doc.length;
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.from <= lineStart) continue;
    const m = HEADING.exec(n.name);
    if (m && Number(m[1]) <= level) {
      end = n.from - 1;
      break;
    }
  }
  // Blank lines before the next heading stay visible.
  while (end > lineEnd && /\s/.test(state.doc.sliceString(end - 1, end))) end--;
  return end > lineEnd ? { from: lineEnd, to: end } : null;
});

function marker(open: boolean): HTMLElement {
  const el = document.createElement('span');
  el.className = `cm-md-fold ${open ? 'cm-md-fold-open' : 'cm-md-fold-closed'}`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

export const PHRASES: Record<string, string> = {
  'Fold line': 'Abschnitt einklappen',
  'Unfold line': 'Abschnitt ausklappen',
  'folded code': 'eingeklappt',
  unfold: 'ausklappen',
  'Folded lines': 'Eingeklappte Zeilen',
  'Unfolded lines': 'Ausgeklappte Zeilen',
  'Find': 'Suchen',
  'Replace': 'Ersetzen',
  'next': 'nächster',
  'previous': 'vorheriger',
  'all': 'alle',
  'match case': 'Groß/klein',
  'by word': 'ganzes Wort',
  'regexp': 'regulärer Ausdruck',
  'replace': 'ersetzen',
  'replace all': 'alle ersetzen',
  'close': 'schließen',
  'current match': 'aktueller Treffer',
  'replaced $ matches': '$ Treffer ersetzt',
  'replaced match on line $': 'Treffer in Zeile $ ersetzt',
  'on line': 'in Zeile',
  'Go to line': 'Gehe zu Zeile',
  'go': 'los',
};

export function foldingAndSearch(): Extension {
  return [
    EditorState.phrases.of(PHRASES),
    headingSections,
    codeFolding({ placeholderText: '…' }),
    foldGutter({ markerDOM: marker }),
    search({ top: true }),
    keymap.of([...foldKeymap, ...searchKeymap]),
  ];
}
