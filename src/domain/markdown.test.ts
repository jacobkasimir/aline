import { describe, expect, it } from 'vitest';
import { applyTemplateVariables, extractWikiLinks, markdownPlainText, renameWikiLinks, safeFileName, toggleTaskCheckbox, wikiResolver } from './markdown';
import { legacyContentToMarkdown } from './legacyNotes';

describe('wiki links', () => {
  it('parses titles, paths, headings and aliases, ignoring code', () => {
    const md = 'A [[Plan]] B [[Aufgaben/Steuer|die Steuer]] C [[Idee#Teil 2]]\n```\n[[im Code]]\n```\n`[[inline]]`';
    expect(extractWikiLinks(md).map(({ target, title, heading, alias }) => ({ target, title, heading, alias }))).toEqual([
      { target: 'Plan', title: 'Plan', heading: undefined, alias: undefined },
      { target: 'Aufgaben/Steuer', title: 'Steuer', heading: undefined, alias: 'die Steuer' },
      { target: 'Idee', title: 'Idee', heading: 'Teil 2', alias: undefined },
    ]);
  });
  it('renames links but keeps paths, headings and labels', () => {
    expect(renameWikiLinks('[[alt]] [[Ordner/Alt#K|x]] [[Altbau]]', 'Alt', 'Neu')).toBe('[[Neu]] [[Ordner/Neu#K|x]] [[Altbau]]');
  });
  it('resolves notes before tasks, and Aufgaben/… only to tasks', () => {
    const r = wikiResolver([{ id: 'n', title: 'Steuer' }], [{ id: 't', title: 'Steuer' }, { id: 'u', title: 'Nur Aufgabe' }]);
    expect(r({ target: 'Steuer', title: 'Steuer' })).toEqual({ type: 'note', id: 'n' });
    expect(r({ target: 'Aufgaben/Steuer', title: 'Steuer' })).toEqual({ type: 'task', id: 't' });
    expect(r({ target: 'nur aufgabe', title: 'nur aufgabe' })).toEqual({ type: 'task', id: 'u' });
    expect(r({ target: 'Fehlt', title: 'Fehlt' })).toBeNull();
  });
});

describe('markdown helpers', () => {
  it('extracts plain text for search', () => {
    expect(markdownPlainText('# Titel\n\n- [x] **Fett** und [[Ziel|Label]]\n> Zitat')).toBe('Titel\nFett und Label\nZitat');
  });
  it('toggles the n-th checkbox outside code', () => {
    const md = '- [ ] a\n```\n- [ ] code\n```\n- [x] b';
    expect(toggleTaskCheckbox(md, 1)).toBe('- [ ] a\n```\n- [ ] code\n```\n- [ ] b');
    expect(toggleTaskCheckbox(md, 0)).toBe('- [x] a\n```\n- [ ] code\n```\n- [x] b');
  });
  it('fills template variables and makes safe file names', () => {
    expect(applyTemplateVariables('{{title}} – {{ date }}', { title: 'T', date: '2026-12-01', time: '09:00' })).toBe('T – 2026-12-01');
    expect(safeFileName('a/b: c?')).toBe('a-b- c-');
  });
});

describe('legacy block notes', () => {
  it('converts sections, tables, callouts and reference fields', () => {
    const { body, properties } = legacyContentToMarkdown(
      { version: 1, blocks: [{ id: 's', type: 'section', title: 'Teil', collapsed: false, children: [{ id: 'q', type: 'callout', text: 'Hinweis' }, { id: 'f', type: 'field', field: { label: 'Bezug', type: 'reference', value: { type: 'note', id: 'x' } } }] }, { id: 't', type: 'table', rows: [['A', 'B'], ['1', '2']] }] },
      (r) => (r.id === 'x' ? { title: 'Ziel', linkable: true } : null),
    );
    expect(properties).toEqual({ Bezug: '[[Ziel]]' });
    expect(body).toBe('## Teil\n\n> [!note]\n> Hinweis\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  });
  it('tolerates broken content', () => {
    expect(legacyContentToMarkdown(null, () => null)).toEqual({ body: '', properties: {} });
    expect(legacyContentToMarkdown({ blocks: [42, { type: 'paragraph' }] }, () => null).body).toBe('');
  });
});
