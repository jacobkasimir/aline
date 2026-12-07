import { describe, expect, it } from 'vitest';
import { applyTextEdit } from '../../../domain/markdown';
import { applySlash, slashMatches, type SlashId } from './slashCommands';

/** Runs the command for the `/query` ending at `|`; returns the text with `|` at the caret. */
function slash(src: string, id: SlashId): string | null {
  const to = src.indexOf('|');
  const v = src.replace('|', '');
  const from = v.lastIndexOf('/', to);
  const e = applySlash(v, from, to, id, new Date(2026, 11, 7, 9, 5));
  if (!e) return null;
  const out = applyTextEdit(v, e);
  return `${out.slice(0, e.selStart)}|${out.slice(e.selEnd)}`;
}

describe('slash menu', () => {
  it('matches labels and keywords, best first', () => {
    expect(slashMatches('tab')[0]!.id).toBe('table');
    expect(slashMatches('todo')[0]!.id).toBe('task');
    expect(slashMatches('überschrift').map((c) => c.id)).toEqual(['h1', 'h2', 'h3']);
    expect(slashMatches('xyz')).toEqual([]);
  });
  it('turns the line into a block and drops the /query', () => {
    expect(slash('Einkauf /h2|', 'h2')).toBe('## Einkauf |');
    expect(slash('/check|', 'task')).toBe('- [ ] |');
    expect(slash('- Milch /zit|', 'quote')).toBe('> Milch |');
  });
  it('inserts a divider without making a setext heading', () => {
    expect(slash('Text\n/tr|', 'divider')).toBe('Text\n\n---\n|\n');
  });
  it('callouts and toggles', () => {
    expect(slash('/hin|', 'callout')).toBe('> [!note]\n> |');
    expect(slash('Details /ein|', 'toggle')).toBe('> [!note]- Details\n> |');
  });
  it('date and time in German format', () => {
    expect(slash('am /dat|', 'date')).toBe('am 07.12.2026|');
    expect(slash('um /zeit|', 'time')).toBe('um 09:05|');
  });
  it('leaves picker commands to the editor', () => {
    expect(slash('/bild|', 'image')).toBeNull();
  });
});
