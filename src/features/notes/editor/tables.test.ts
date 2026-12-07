import { describe, expect, it } from 'vitest';
import { applyTextEdit, type TextEdit } from '../../../domain/markdown';
import { insertTable, tableAddColumn, tableAddRow, tableAt, tableDeleteColumn, tableDeleteRow, tableMove } from './tables';

const T = '| A   | B   |\n| --- | --- |\n| 1   | 2   |';
const apply = (v: string, e: TextEdit | null) => {
  if (!e) throw new Error('no edit');
  const out = applyTextEdit(v, e);
  return { out, sel: out.slice(e.selStart, e.selEnd) };
};

describe('tables', () => {
  it('reads the table and the caret cell', () => {
    const t = tableAt(`Text\n\n${T}\n\nmehr`, 6 + T.indexOf('2'))!;
    expect(t.rows).toEqual([['A', 'B'], ['1', '2']]);
    expect([t.row, t.col]).toEqual([1, 1]);
    expect(tableAt('| nur eine Zeile |', 2)).toBeNull();
  });
  it('inserts a table on an empty line with the first header selected', () => {
    const { out, sel } = apply('Hallo\n', insertTable('Hallo\n', 6, 2, 1));
    expect(out).toBe('Hallo\n\n| Spalte 1 | Spalte 2 |\n| -------- | -------- |\n|          |          |\n');
    expect(sel).toBe('Spalte 1');
  });
  it('adds and deletes rows and columns, keeping pipes aligned', () => {
    const row = apply(T, tableAddRow(T, T.indexOf('1'))).out;
    expect(row.split('\n')).toHaveLength(4);
    const col = apply(T, tableAddColumn(T, T.indexOf('A'))).out;
    expect(col.split('\n')[0]).toBe('| A   | Spalte 3 | B   |');
    expect(apply(T, tableDeleteRow(T, T.indexOf('1'))).out).toBe('| A   | B   |\n| --- | --- |');
    expect(tableDeleteRow(T, T.indexOf('A'))).toBeNull();
    expect(apply(T, tableDeleteColumn(T, T.indexOf('B'))).out).toBe('| A   |\n| --- |\n| 1   |');
  });
  it('Tab moves to the next cell; past the last cell it adds a row', () => {
    expect(apply(T, tableMove(T, T.indexOf('A'), 1)).sel).toBe('B');
    expect(apply(T, tableMove(T, T.indexOf('B'), 1)).sel).toBe('1');
    expect(apply(T, tableMove(T, T.indexOf('1'), -1)).sel).toBe('B');
    expect(apply(T, tableMove(T, T.indexOf('2'), 1)).out.split('\n')).toHaveLength(4);
  });
  it('keeps escaped pipes inside a cell', () => {
    const v = '| a \\| b | c |\n| --- | --- |';
    expect(tableAt(v, 3)!.rows[0]).toEqual(['a \\| b', 'c']);
  });
});
