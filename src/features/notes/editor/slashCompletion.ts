/** Shows the "/" menu (slashCommands.ts) as an autocomplete list in the editor. */
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { slashMatches, type SlashId } from './slashCommands';

const CODE = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText']);

/** `run` gets the range of the typed `/query` and carries out the command. */
export function slashCompletionSource(run: (view: EditorView, id: SlashId, from: number, to: number) => void) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/(?:^|\s)\/[\p{L}\d]{0,20}$/u);
    if (!m) return null;
    for (let n: SyntaxNode | null = syntaxTree(ctx.state).resolveInner(ctx.pos, -1); n; n = n.parent) if (CODE.has(n.name)) return null;
    const slash = m.from + m.text.indexOf('/');
    const matches = slashMatches(m.text.slice(m.text.indexOf('/') + 1));
    if (!matches.length) return null;
    return {
      from: slash + 1,
      filter: false,
      options: matches.map((c, i): Completion => ({
        label: c.label,
        detail: c.hint,
        boost: -i,
        apply: (view, completion, _from, to) => {
          view.dispatch({ annotations: pickedCompletion.of(completion) });
          run(view, c.id, slash, to);
        },
      })),
    };
  };
}
