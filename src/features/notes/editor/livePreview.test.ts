import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { ensureSyntaxTree, LanguageSupport } from '@codemirror/language';
import { noteMarkdown } from './markdownLanguage';
import { collectPreview, revealedLines, type PreviewItem } from './livePreview';

/** Builds the preview for `doc`; `§` marks the caret (none: editor not focused). */
function preview(src: string): { doc: string; items: PreviewItem[] } {
  const caret = src.indexOf('§');
  const doc = caret >= 0 ? src.slice(0, caret) + src.slice(caret + 1) : src;
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(Math.max(0, caret)), extensions: [new LanguageSupport(noteMarkdown)] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return { doc, items: collectPreview(state, revealedLines(state, caret >= 0)) };
}

/** The text that stays visible (hidden ranges removed, widgets as placeholders). */
function visible(src: string): string {
  const { doc, items } = preview(src);
  const cuts = items
    .filter((i): i is Extract<PreviewItem, { from: number; to: number }> & { type: 'hide' | 'bullet' | 'task' | 'hr' | 'label' | 'image' } => ['hide', 'bullet', 'task', 'hr', 'label'].includes(i.type) || (i.type === 'image' && i.replace))
    .sort((a, b) => b.from - a.from);
  let out = doc;
  for (const c of cuts) {
    const ph = c.type === 'bullet' ? '•' : c.type === 'task' ? (c.checked ? '[☑]' : '[☐]') : c.type === 'hr' ? '<hr>' : c.type === 'label' ? `<${c.text}>` : c.type === 'image' ? `<img ${c.name}>` : '';
    out = out.slice(0, c.from) + ph + out.slice(c.to);
  }
  return out;
}

const hidden = (src: string) => preview(src).items.filter((i) => i.type === 'hide').map((i) => (i.type === 'hide' ? preview(src).doc.slice(i.from, i.to) : ''));

describe('live preview: hidden markup', () => {
  it('renders everything when the editor is not focused', () => {
    expect(visible('# Titel\nEin **fetter** und *kursiver* Text mit ~~alt~~ und `code` und ==wichtig==.')).toBe('Titel\nEin fetter und kursiver Text mit alt und code und wichtig.');
  });

  it('keeps the raw markup on the caret line only', () => {
    expect(visible('# Titel§\nEin **fetter** Text')).toBe('# Titel\nEin fetter Text');
    expect(visible('# Titel\nEin **fet§ter** Text')).toBe('Titel\nEin **fetter** Text');
  });

  it('reveals every line of a selection', () => {
    const doc = '**a**\n**b**\n**c**';
    const state = EditorState.create({ doc, selection: EditorSelection.range(2, 8), extensions: [new LanguageSupport(noteMarkdown)] });
    ensureSyntaxTree(state, doc.length, 5000);
    expect([...revealedLines(state, true)]).toEqual([1, 2]);
    expect(collectPreview(state, revealedLines(state, true)).filter((i) => i.type === 'hide').map((i) => (i.type === 'hide' ? i.from : -1))).toEqual([12, 15]);
  });

  it('hides heading markers including the space, also closing hashes', () => {
    expect(hidden('## Plan ##')).toEqual(['## ', ' ##']);
    const line = preview('### Drei').items.find((i) => i.type === 'line');
    expect(line).toMatchObject({ type: 'line', at: 0, cls: 'cm-md-h cm-md-h3' });
  });

  it('wiki links show the title or alias without brackets', () => {
    expect(visible('Siehe [[Steuer abgeben]] und [[Projekt Alpha|Alpha]].')).toBe('Siehe Steuer abgeben und Alpha.');
    const marks = preview('[[Ordner/Projekt#Ziele|Alpha]]').items.filter((i) => i.type === 'mark');
    expect(marks).toEqual([{ type: 'mark', from: 23, to: 28, cls: 'cm-md-wikilink', wiki: 'Ordner/Projekt#Ziele' }]);
    // On the caret line the source stays, still marked as a link.
    expect(visible('[[Steuer§]]')).toBe('[[Steuer]]');
  });

  it('Markdown links hide the URL; bare URLs stay', () => {
    expect(visible('Mehr [hier](https://example.org "Titel") oder https://a.de')).toBe('Mehr hier oder https://a.de');
    const marks = preview('[hier](https://example.org)').items.filter((i) => i.type === 'mark');
    expect(marks[0]).toMatchObject({ cls: 'cm-md-link', href: 'https://example.org', from: 1, to: 5 });
    // `[x]` without URL is plain text.
    expect(visible('[x] bleibt')).toBe('[x] bleibt');
  });

  it('lists: bullets, checkboxes, numbers', () => {
    expect(visible('- eins\n- [ ] offen\n- [x] erledigt\n1. erstens')).toBe('• eins\n[☐]offen\n[☑]erledigt\n1. erstens');
    const task = preview('- [x] erledigt').items.find((i) => i.type === 'task');
    expect(task).toEqual({ type: 'task', from: 0, to: 6, checked: true, box: 3 });
    // Caret line keeps the source.
    expect(visible('- [ ] of§fen\n- [ ] zwei')).toBe('- [ ] offen\n[☐]zwei');
  });

  it('quotes and callouts', () => {
    expect(visible('> Zitat\n> weiter')).toBe('Zitat\nweiter');
    expect(visible('> [!warning] Vorsicht\n> Text')).toBe('Vorsicht\nText');
    expect(visible('> [!tip]\n> Text')).toBe('<Tipp>\nText');
    const lines = preview('> [!warning] Vorsicht\n> Text').items.filter((i) => i.type === 'line').map((i) => (i.type === 'line' ? i.cls : ''));
    expect(lines[0]).toContain('cm-md-callout-warning');
    expect(lines[0]).toContain('cm-md-callout-title');
  });

  it('horizontal rule and escapes', () => {
    expect(visible('a\n\n---\n\nb \\*nicht kursiv\\*')).toBe('a\n\n<hr>\n\nb *nicht kursiv*');
  });

  it('image embeds become images; on the caret line the image follows the source', () => {
    expect(visible('Foto:\n![[bild-1.jpg|300]]')).toBe('Foto:\n<img bild-1.jpg>');
    const img = preview('Foto:\n![[Ordner/bild-1.jpg|300]]').items.find((i) => i.type === 'image');
    expect(img).toMatchObject({ name: 'bild-1.jpg', width: 300, replace: true });
    const active = preview('![[bild-1.jpg]]§').items.find((i) => i.type === 'image');
    expect(active).toMatchObject({ replace: false, to: 15 });
  });

  it('leaves code untouched', () => {
    expect(visible('```\n**nicht fett** [[kein Link]]\n```')).toBe('```\n**nicht fett** [[kein Link]]\n```');
    expect(visible('`**x**` und **y**')).toBe('**x** und y');
  });
});
