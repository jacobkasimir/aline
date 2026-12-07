import { describe, expect, it } from 'vitest';
import { isNoteColor, noteColorLabel, noteColorRank, parseNoteColor } from './noteColors';

describe('note colours', () => {
  it('accept only known keys', () => {
    expect(isNoteColor('red')).toBe(true);
    expect(isNoteColor('#ff0000')).toBe(false);
    expect(isNoteColor(undefined)).toBe(false);
  });
  it('labels, ranks and parsing', () => {
    expect(noteColorLabel('teal')).toBe('Türkis');
    expect(noteColorLabel(undefined)).toBe('Keine Farbe');
    expect(noteColorRank('red')).toBeLessThan(noteColorRank('pink'));
    expect(noteColorRank(undefined)).toBeGreaterThan(noteColorRank('pink'));
    expect(parseNoteColor(' GRÜN ')).toBe('green');
    expect(parseNoteColor('yellow')).toBe('yellow');
    expect(parseNoteColor(3)).toBeUndefined();
  });
});
