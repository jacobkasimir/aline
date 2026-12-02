/**
 * CSV helpers with RFC 4180 quoting and spreadsheet formula-injection protection.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Neutralises values that spreadsheet apps would interpret as formulas. */
export function neutralizeFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

export function csvCell(value: string | number | null | undefined, sep: string, opts: { userText?: boolean } = {}): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (opts.userText) s = neutralizeFormula(s);
  if (s.includes(sep) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    s = `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][], sep = ',', userTextColumns: Set<number> = new Set()): string {
  const lines = [header.map((h) => csvCell(h, sep)).join(sep)];
  for (const r of rows) lines.push(r.map((v, i) => csvCell(v, sep, { userText: userTextColumns.has(i) })).join(sep));
  return lines.join('\r\n') + '\r\n';
}
