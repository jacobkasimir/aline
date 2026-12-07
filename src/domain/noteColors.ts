/**
 * Note colours (like Apple Notes' and Google Keep's labels): a fixed set of keys, so the stored
 * value stays theme-independent; CSS maps each key to a tone that works in light and dark mode.
 */
export const NOTE_COLORS = [
  { key: 'red', label: 'Rot' },
  { key: 'orange', label: 'Orange' },
  { key: 'yellow', label: 'Gelb' },
  { key: 'green', label: 'Grün' },
  { key: 'teal', label: 'Türkis' },
  { key: 'blue', label: 'Blau' },
  { key: 'purple', label: 'Lila' },
  { key: 'pink', label: 'Pink' },
] as const;

export type NoteColor = (typeof NOTE_COLORS)[number]['key'];

const KEYS = new Set<string>(NOTE_COLORS.map((c) => c.key));

export const isNoteColor = (v: unknown): v is NoteColor => typeof v === 'string' && KEYS.has(v);

export const noteColorLabel = (c: NoteColor | undefined | null): string => NOTE_COLORS.find((x) => x.key === c)?.label ?? 'Keine Farbe';

/** Position in the palette (for sorting); notes without a colour come last. */
export const noteColorRank = (c: string | undefined | null): number => {
  const i = NOTE_COLORS.findIndex((x) => x.key === c);
  return i < 0 ? NOTE_COLORS.length : i;
};

/** Reads `farbe:` from a Markdown file's properties: the German label or the key, any case. */
export function parseNoteColor(v: unknown): NoteColor | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLocaleLowerCase('de');
  return NOTE_COLORS.find((c) => c.key === s || c.label.toLocaleLowerCase('de') === s)?.key;
}
