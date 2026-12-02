/** RFC 4122 v4 UUIDs. Falls back to getRandomValues where randomUUID is unavailable (non-secure contexts). */
export function uuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Deterministic ID for generated records (recurring occurrences, defaults, links).
 * Two devices generating the same thing offline produce the same ID, so sync merges
 * them instead of creating duplicates. Only used for newly generated records.
 */
export function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${parts.map((p) => p.replace(/[^A-Za-z0-9:._-]/g, '-')).join('_')}`;
}
