import { describe, expect, it } from 'vitest';
import { findHeading, findUnlinkedMention, headingSlug, linkFirstMention, linksToTitle, mentionContext, noteHeadings, slugger } from './noteStructure';
import { extractWikiLinks } from './markdown';

describe('headings', () => {
  it('slugs keep letters (also umlauts) and numbers', () => {
    expect(headingSlug('Größe & Gewicht 2026!')).toBe('größe-gewicht-2026');
    expect(headingSlug('???')).toBe('abschnitt');
  });
  it('slugger makes repeated headings unique', () => {
    const s = slugger();
    expect([s('Notizen'), s('Notizen'), s('Notizen')]).toEqual(['h-notizen', 'h-notizen-2', 'h-notizen-3']);
  });
  it('lists ATX headings outside code blocks', () => {
    const md = '# Titel\nText\n```\n# kein Titel\n```\n## Teil A ##\n### Teil B';
    expect(noteHeadings(md).map((h) => [h.level, h.text])).toEqual([[1, 'Titel'], [2, 'Teil A'], [3, 'Teil B']]);
    expect(noteHeadings(md)[1]!.from).toBe(md.indexOf('## Teil A'));
  });
  it('finds a heading by text (any case) or slug', () => {
    const md = '# Einkauf\n## Zutaten';
    expect(findHeading(md, 'zutaten')?.text).toBe('Zutaten');
    expect(findHeading(md, 'h-zutaten')?.text).toBe('Zutaten');
    expect(findHeading(md, 'Fehlt')).toBeNull();
  });
});

describe('unlinked mentions', () => {
  it('finds whole-word mentions, ignoring links, code and URLs', () => {
    expect(findUnlinkedMention('Siehe [[Projekt]] und `Projekt` und https://x.de/Projekt', 'Projekt')).toBeNull();
    expect(findUnlinkedMention('Projektplan', 'Projekt')).toBeNull();
    const md = 'Morgen: das Projekt besprechen.';
    expect(findUnlinkedMention(md, 'projekt')).toEqual({ start: md.indexOf('Projekt'), end: md.indexOf('Projekt') + 7 });
  });
  it('ignores titles that are too short', () => {
    expect(findUnlinkedMention('ab ab ab', 'ab')).toBeNull();
  });
  it('detects existing links, with heading or alias', () => {
    expect(linksToTitle('[[projekt#Ziele|hier]]', 'Projekt')).toBe(true);
    expect(linksToTitle('Projekt', 'Projekt')).toBe(false);
  });
  it('links the first mention, keeping the written text', () => {
    expect(linkFirstMention('Das Projekt und das Projekt.', 'Projekt')).toBe('Das [[Projekt]] und das Projekt.');
    expect(linkFirstMention('Das projekt.', 'Projekt')).toBe('Das [[Projekt|projekt]].');
    expect(linkFirstMention('Nichts.', 'Projekt')).toBeNull();
  });
  it('shows a short context around the mention', () => {
    const md = `${'x'.repeat(100)} Projekt ${'y'.repeat(100)}`;
    const ctx = mentionContext(md, findUnlinkedMention(md, 'Projekt')!, 10);
    expect(ctx.startsWith('…')).toBe(true);
    expect(ctx.endsWith('…')).toBe(true);
    expect(ctx).toContain('Projekt');
  });
});

describe('wiki links with headings', () => {
  it('[[#Heading]] links stay inside the note and are not indexed', () => {
    expect(extractWikiLinks('[[#Ziele]] [[Plan#Ziele|Plan]]').map((l) => l.target)).toEqual(['Plan']);
  });
});
