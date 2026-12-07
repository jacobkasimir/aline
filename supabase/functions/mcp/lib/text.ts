/** Text helpers for searching. Pure: runs in Deno and Node. */

/** Normalised for comparison: Unicode NFC, German lower-casing. */
export function norm(s: string): string {
  return s.normalize('NFC').toLocaleLowerCase('de');
}

const words = (q: string) => norm(q).split(/\s+/).filter(Boolean);

/** True if every word of the query occurs somewhere in the haystack (any of the strings). */
export function matches(haystack: string[], query: string): boolean {
  const w = words(query);
  if (w.length === 0) return true;
  const h = haystack.map(norm).join('\n');
  return w.every((x) => h.includes(x));
}

/** A short excerpt of `body` around the first query word (or the start), whitespace collapsed. */
export function snippet(body: string, query: string, len = 160): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (flat.length <= len) return flat;
  const lower = norm(flat);
  // NFC + lower-casing can change string length for rare characters; fall back to the start then.
  const first = lower.length === flat.length ? words(query).map((w) => lower.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] : undefined;
  if (first === undefined) return flat.slice(0, len) + '…';
  const start = Math.max(0, Math.min(first - Math.floor(len / 4), flat.length - len));
  return (start > 0 ? '…' : '') + flat.slice(start, start + len) + (start + len < flat.length ? '…' : '');
}
