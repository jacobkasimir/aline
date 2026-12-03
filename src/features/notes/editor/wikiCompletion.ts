/**
 * `[[` autocomplete: notes and tasks by title (prefix matches first, notes before tasks),
 * plus "Neue Notiz" when nothing matches exactly. Picking an entry closes the link.
 */
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import type { LinkCandidate } from '../MarkdownView';

export interface WikiOption extends LinkCandidate {
  /** Text inserted between the brackets. */
  insert: string;
}

const norm = (s: string) => s.toLocaleLowerCase('de');

export function wikiOptions(candidates: readonly LinkCandidate[], selfId: string, query: string, limit = 8): WikiOption[] {
  const q = norm(query.trim());
  const noteTitles = new Set(candidates.filter((c) => c.type === 'note').map((c) => norm(c.title)));
  const list: WikiOption[] = candidates
    .filter((c) => c.id !== selfId && (!q || norm(c.title).includes(q)))
    .sort((a, b) => Number(norm(b.title).startsWith(q)) - Number(norm(a.title).startsWith(q)) || (a.type === b.type ? a.title.localeCompare(b.title, 'de') : a.type === 'note' ? -1 : 1))
    .slice(0, limit)
    // A task whose title equals a note's resolves to the note, so point at the vault's task folder.
    .map((c) => ({ ...c, insert: c.type === 'task' && noteTitles.has(norm(c.title)) ? `Aufgaben/${c.title}` : c.title }));
  if (q && !candidates.some((c) => norm(c.title) === q)) list.push({ type: 'note', id: '', title: query.trim(), insert: query.trim(), done: false });
  return list;
}

const CODE = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText']);

export function wikiCompletionSource(get: () => { candidates: readonly LinkCandidate[]; selfId: string }) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!m) return null;
    for (let n: SyntaxNode | null = syntaxTree(ctx.state).resolveInner(ctx.pos, -1); n; n = n.parent) if (CODE.has(n.name)) return null;
    const { candidates, selfId } = get();
    const query = m.text.slice(2);
    const options = wikiOptions(candidates, selfId, query);
    if (!options.length) return null;
    return {
      from: m.from + 2,
      filter: false,
      options: options.map((o, i): Completion => ({
        label: o.title,
        detail: !o.id ? 'Neue Notiz' : o.type === 'task' ? (o.done ? 'Aufgabe · erledigt' : 'Aufgabe') : 'Notiz',
        type: o.type === 'task' ? 'task' : 'note',
        boost: -i,
        apply: (view, completion, from, to) => {
          const closed = view.state.sliceDoc(to, to + 2) === ']]';
          view.dispatch({
            changes: { from, to, insert: closed ? o.insert : `${o.insert}]]` },
            selection: { anchor: from + o.insert.length + 2 },
            annotations: pickedCompletion.of(completion),
            userEvent: 'input.complete',
          });
        },
      })),
    };
  };
}
