import { describe, expect, it } from 'vitest';
import { applyTextEdit, type TextEdit } from '../../../domain/markdown';
import { setLinePrefix, toggleBulletList, toggleCode, toggleHeading, toggleNumberedList, toggleQuote, toggleTaskDone, toggleWrap } from './formatting';
import { wikiOptions } from './wikiCompletion';

/** `[` `]` mark the selection (or `|` the caret); the result is shown the same way. */
function run(src: string, fn: (v: string, a: number, b: number) => TextEdit): string {
  let a: number;
  let b: number;
  let v: string;
  if (src.includes('|')) {
    a = b = src.indexOf('|');
    v = src.replace('|', '');
  } else {
    a = src.indexOf('[');
    b = src.indexOf(']') - 1;
    v = src.replace('[', '').replace(']', '');
  }
  const e = fn(v, a, b);
  const out = applyTextEdit(v, e);
  return e.selStart === e.selEnd ? `${out.slice(0, e.selStart)}|${out.slice(e.selStart)}` : `${out.slice(0, e.selStart)}[${out.slice(e.selStart, e.selEnd)}]${out.slice(e.selEnd)}`;
}

describe('toggleWrap', () => {
  it('wraps and unwraps the selection', () => {
    expect(run('ein [Wort] hier', (v, a, b) => toggleWrap(v, a, b, '**'))).toBe('ein **[Wort]** hier');
    expect(run('ein **[Wort]** hier', (v, a, b) => toggleWrap(v, a, b, '**'))).toBe('ein [Wort] hier');
    expect(run('ein [**Wort**] hier', (v, a, b) => toggleWrap(v, a, b, '**'))).toBe('ein [Wort] hier');
  });
  it('inserts an empty pair at the caret', () => {
    expect(run('a | b', (v, a, b) => toggleWrap(v, a, b, '*'))).toBe('a *|* b');
    expect(run('a | b', (v, a, b) => toggleWrap(v, a, b, '[[', ']]'))).toBe('a [[|]] b');
  });
  it('italic does not eat bold markers', () => {
    expect(run('**[fett]**', (v, a, b) => toggleWrap(v, a, b, '*'))).toBe('***[fett]***');
    expect(run('***[beides]***', (v, a, b) => toggleWrap(v, a, b, '*'))).toBe('**[beides]**');
  });
});

describe('line formatting', () => {
  it('heading toggles', () => {
    expect(run('Tit|el', toggleHeading)).toBe('## Tit|el');
    expect(run('## Tit|el', toggleHeading)).toBe('Tit|el');
    expect(run('# Tit|el', (v, a, b) => toggleHeading(v, a, b))).toBe('Tit|el');
  });
  it('bullet list toggles and converts other lists', () => {
    expect(run('[eins\nzwei]', toggleBulletList)).toBe('[- eins\n- zwei]');
    expect(run('[- eins\n- zwei]', toggleBulletList)).toBe('[eins\nzwei]');
    expect(run('1. ei|ns', toggleBulletList)).toBe('- ei|ns');
  });
  it('code: inline or fenced', () => {
    expect(run('a [b] c', toggleCode)).toBe('a `[b]` c');
    expect(run('[x\ny]', toggleCode)).toBe('```\n[x\ny]\n```');
  });
  it('⌘↩ checks and unchecks a checklist item, or makes one', () => {
    expect(run('- [ ] Mi|lch', (v, a) => toggleTaskDone(v, a))).toBe('- [x] Mi|lch');
    expect(run('  1. [X] Mi|lch', (v, a) => toggleTaskDone(v, a))).toBe('  1. [ ] Mi|lch');
    expect(run('Mi|lch', (v, a) => toggleTaskDone(v, a))).toBe('- [ ] Mi|lch');
  });
});

describe('wikiOptions', () => {
  const c = [
    { type: 'note' as const, id: 'n1', title: 'Projekt Alpha' },
    { type: 'note' as const, id: 'n2', title: 'Steuer' },
    { type: 'task' as const, id: 't1', title: 'Steuer abgeben' },
    { type: 'task' as const, id: 't2', title: 'Steuer' },
  ];
  it('prefix matches first, self excluded, new note offered', () => {
    expect(wikiOptions(c, 'n1', 'steu').map((o) => o.insert)).toEqual(['Steuer', 'Aufgaben/Steuer', 'Steuer abgeben', 'steu']);
    expect(wikiOptions(c, 'n1', 'Steuer').some((o) => !o.id)).toBe(false);
    expect(wikiOptions(c, 'n1', '').map((o) => o.id)).toEqual(['n2', 't2', 't1']);
  });
});

describe('numbered lists, quotes and line prefixes', () => {
  it('numbers lines 1..n and removes the numbers again', () => {
    expect(run('[a\nb\nc]', toggleNumberedList)).toBe('[1. a\n2. b\n3. c]');
    expect(run('[1. a\n2. b]', toggleNumberedList)).toBe('[a\nb]');
  });
  it('toggles a quote', () => {
    expect(run('Zit|at', toggleQuote)).toBe('> Zit|at');
    expect(run('> Zit|at', toggleQuote)).toBe('Zit|at');
  });
  it('setLinePrefix replaces heading, list or quote markers', () => {
    expect(run('## Ti|tel', (v, a, b) => setLinePrefix(v, a, b, '- [ ] '))).toBe('- [ ] Ti|tel');
    expect(run('- [x] Auf|gabe', (v, a, b) => setLinePrefix(v, a, b, '# '))).toBe('# Auf|gabe');
  });
});
