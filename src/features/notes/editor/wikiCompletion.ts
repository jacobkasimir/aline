/**
 * `[[` autocomplete: notes and tasks by title (prefix matches first, notes before tasks),
 * plus "Neue Notiz" when nothing matches exactly. Picking an entry closes the link.
 * `[[Note#` offers that note's headings (`[[#` this note's); `>>` and `@` start a link too.
 */
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import type { LinkCandidate } from '../MarkdownView';
import { noteHeadings } from '../../../domain/noteStructure';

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

export interface WikiContext {
  candidates: readonly LinkCandidate[];
  selfId: string;
  /** Headings of another note (for `[[Note#…`). */
  headingsOf: (noteId: string) => Promise<string[]>;
}

const inCode = (ctx: CompletionContext) => {
  for (let n: SyntaxNode | null = syntaxTree(ctx.state).resolveInner(ctx.pos, -1); n; n = n.parent) if (CODE.has(n.name)) return true;
  return false;
};

const detailOf = (o: WikiOption) => (!o.id ? 'Neue Notiz' : o.type === 'task' ? (o.done ? 'Aufgabe · erledigt' : 'Aufgabe') : 'Notiz');

/** `[[Note#` / `[[#`: the headings of that note (or of this one). */
async function headingCompletion(ctx: CompletionContext, get: () => WikiContext): Promise<CompletionResult | null> {
  const m = ctx.matchBefore(/\[\[([^\]\n|#]*)#([^\]\n|#]*)$/);
  if (!m) return null;
  const hash = m.text.lastIndexOf('#');
  const title = m.text.slice(2, hash).trim();
  const query = m.text.slice(hash + 1);
  const { candidates, selfId, headingsOf } = get();
  let headings: string[];
  if (!title) headings = noteHeadings(ctx.state.doc.toString()).map((h) => h.text);
  else {
    const key = title.toLocaleLowerCase('de');
    const note = candidates.find((c) => c.type === 'note' && c.title.toLocaleLowerCase('de') === key);
    headings = !note ? [] : note.id === selfId ? noteHeadings(ctx.state.doc.toString()).map((h) => h.text) : await headingsOf(note.id);
  }
  const q = norm(query.trim());
  const options = headings.filter((h) => !q || norm(h).includes(q)).slice(0, 12);
  if (!options.length) return null;
  return {
    from: m.from + hash + 1,
    filter: false,
    options: options.map((h, i): Completion => ({
      label: h,
      detail: 'Abschnitt',
      boost: -i,
      apply: (view, completion, from, to) => {
        const closed = view.state.sliceDoc(to, to + 2) === ']]';
        view.dispatch({ changes: { from, to, insert: closed ? h : `${h}]]` }, selection: { anchor: from + h.length + 2 }, annotations: pickedCompletion.of(completion), userEvent: 'input.complete' });
      },
    })),
  };
}

/** `>>Titel` (Apple Notes) and `@Titel` (Notion): the same choices as `[[`, inserted as `[[Titel]]`. */
function triggerCompletion(ctx: CompletionContext, get: () => WikiContext): CompletionResult | null {
  const m = ctx.matchBefore(/(?:^|\s)>>(?:[^\s[\]|#>][^\n[\]|#]{0,60})?$/) ?? ctx.matchBefore(/(?:^|\s)@[^\s[\]|#@]{0,40}$/);
  if (!m) return null;
  const at = m.text.search(/>>|@/);
  const trigger = m.text.startsWith('>>', at) ? '>>' : '@';
  const start = m.from + at;
  const query = m.text.slice(at + trigger.length);
  const { candidates, selfId } = get();
  const options = wikiOptions(candidates, selfId, query);
  if (!options.length) return null;
  return {
    from: start + trigger.length,
    filter: false,
    options: options.map((o, i): Completion => ({
      label: o.title,
      detail: detailOf(o),
      type: o.type === 'task' ? 'task' : 'note',
      boost: -i,
      apply: (view, completion, _from, to) => {
        const insert = `[[${o.insert}]]`;
        view.dispatch({ changes: { from: start, to, insert }, selection: { anchor: start + insert.length }, annotations: pickedCompletion.of(completion), userEvent: 'input.complete' });
      },
    })),
  };
}

export function wikiCompletionSource(get: () => WikiContext) {
  return (ctx: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> => {
    if (inCode(ctx)) return null;
    if (ctx.matchBefore(/\[\[[^\]\n|#]*#[^\]\n|#]*$/)) return headingCompletion(ctx, get);
    const m = ctx.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!m) return triggerCompletion(ctx, get);
    const { candidates, selfId } = get();
    const query = m.text.slice(2);
    const options = wikiOptions(candidates, selfId, query);
    if (!options.length) return null;
    return {
      from: m.from + 2,
      filter: false,
      options: options.map((o, i): Completion => ({
        label: o.title,
        detail: detailOf(o),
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
