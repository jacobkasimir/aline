import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './csv';

describe('csv', () => {
  it('escapes quotes, separators and newlines', () => {
    expect(csvCell('a"b', ',')).toBe('"a""b"');
    expect(csvCell('a;b', ';')).toBe('"a;b"');
    expect(csvCell('a\nb', ',')).toBe('"a\nb"');
  });
  it('neutralizes formula injection in user text', () => {
    expect(csvCell('=HYPERLINK("x")', ',', { userText: true })).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1', ',', { userText: true })).toBe("'+1");
    expect(csvCell('@SUM', ',', { userText: true })).toBe("'@SUM");
    expect(csvCell('-12', ',')).toBe('-12'); // numeric column, not user text
  });
  it('builds CRLF lines', () => {
    expect(toCsv(['a', 'b'], [[1, 'x']], ',', new Set([1]))).toBe('a,b\r\n1,x\r\n');
  });
});
