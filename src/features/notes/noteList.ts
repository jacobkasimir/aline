/**
 * Notes list like Apple Notes: "Angeheftet" first, then sections by last change
 * (Heute, Gestern, Letzte 7 Tage, Letzte 30 Tage, then months of this year, then years).
 * Pure functions; `now` and `locale` are parameters so they are testable.
 */
import type { Note } from '../../db/types';
import { firstAttachmentName, markdownPlainText } from '../../domain/markdown';
import { NOTE_COLORS, noteColorRank } from '../../domain/noteColors';

export interface NoteSection<T> {
  key: string;
  label: string;
  notes: T[];
}

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Calendar days between the two dates in local time (DST-safe). Future dates give ≤ 0. */
export function daysAgo(ts: number, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(new Date(ts))) / DAY);
}

export function groupNotes<T extends Pick<Note, 'pinned' | 'updatedAt'>>(notes: T[], now: Date, locale = 'de-DE', dateOf: (n: T) => number = (n) => n.updatedAt): NoteSection<T>[] {
  const sorted = [...notes].sort((a, b) => dateOf(b) - dateOf(a));
  const sections: NoteSection<T>[] = [];
  const byKey = new Map<string, NoteSection<T>>();
  const push = (key: string, label: string, n: T) => {
    let s = byKey.get(key);
    if (!s) {
      s = { key, label, notes: [] };
      byKey.set(key, s);
      sections.push(s);
    }
    s.notes.push(n);
  };
  const month = new Intl.DateTimeFormat(locale, { month: 'long' });
  const pinned = sorted.filter((n) => n.pinned);
  if (pinned.length) sections.push({ key: 'pinned', label: 'Angeheftet', notes: pinned });
  // Sections in date order follow automatically from the sort.
  for (const n of sorted) {
    if (n.pinned) continue;
    const d = daysAgo(dateOf(n), now);
    const date = new Date(dateOf(n));
    if (d <= 0) push('today', 'Heute', n);
    else if (d === 1) push('yesterday', 'Gestern', n);
    else if (d <= 7) push('week', 'Letzte 7 Tage', n);
    else if (d <= 30) push('month', 'Letzte 30 Tage', n);
    else if (date.getFullYear() === now.getFullYear()) push(`m-${date.getMonth()}`, month.format(date), n);
    else push(`y-${date.getFullYear()}`, String(date.getFullYear()), n);
  }
  return sections;
}

export type NotesSort = 'updated' | 'created' | 'title' | 'color';

export const NOTES_SORT_LABEL: Record<NotesSort, string> = {
  updated: 'Zuletzt geändert',
  created: 'Erstellt',
  title: 'Titel (A–Z)',
  color: 'Farbe',
};

type Sortable = Pick<Note, 'pinned' | 'updatedAt' | 'createdAt' | 'title' | 'color'>;

const byTitle = new Intl.Collator('de', { sensitivity: 'base', numeric: true });

/**
 * Sections for the chosen order. "Angeheftet" always comes first. By date the sections are
 * Heute, Gestern …; by colour one section per colour (palette order, "Ohne Farbe" last);
 * by title one list A–Z.
 */
export function sectionNotes<T extends Sortable>(notes: T[], sort: NotesSort, now: Date, locale = 'de-DE'): NoteSection<T>[] {
  if (sort === 'updated') return groupNotes(notes, now, locale);
  if (sort === 'created') return groupNotes(notes, now, locale, (n) => n.createdAt);
  const title = (n: T) => n.title.trim() || 'Ohne Titel';
  const sorted = [...notes].sort((a, b) => byTitle.compare(title(a), title(b)) || b.updatedAt - a.updatedAt);
  const pinned = sorted.filter((n) => n.pinned);
  const rest = sorted.filter((n) => !n.pinned);
  const sections: NoteSection<T>[] = pinned.length ? [{ key: 'pinned', label: 'Angeheftet', notes: pinned }] : [];
  if (sort === 'title') {
    if (rest.length) sections.push({ key: 'all', label: 'Alle Notizen', notes: rest });
    return sections;
  }
  const ranks = [...new Set(rest.map((n) => noteColorRank(n.color)))].sort((a, b) => a - b);
  for (const r of ranks) {
    const c = NOTE_COLORS[r];
    sections.push({ key: c ? `color-${c.key}` : 'color-none', label: c ? c.label : 'Ohne Farbe', notes: rest.filter((n) => noteColorRank(n.color) === r) });
  }
  return sections;
}

const SORT_KEY = 'aline.notesSort';

export function storedNotesSort(): NotesSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return v === 'created' || v === 'title' || v === 'color' ? v : 'updated';
  } catch {
    return 'updated';
  }
}

export function storeNotesSort(v: NotesSort): void {
  try {
    localStorage.setItem(SORT_KEY, v);
  } catch {
    /* not remembered */
  }
}

/** Short date for a row: time today, "Gestern", weekday within a week, else the date. */
export function relativeNoteDate(ts: number, now: Date, locale = 'de-DE'): string {
  const d = daysAgo(ts, now);
  if (d <= 0) return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(ts);
  if (d === 1) return 'Gestern';
  if (d < 7) return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(ts);
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: '2-digit' }).format(ts);
}

/** Plain-text preview (a heading repeating the title is skipped). */
export function notePreview(n: Pick<Note, 'title' | 'body'>, max = 200): string {
  const lines = markdownPlainText(n.body).split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines[0] && lines[0].toLocaleLowerCase('de') === n.title.trim().toLocaleLowerCase('de')) lines.shift();
  const text = lines.join(' · ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export const noteThumbnail = (n: Pick<Note, 'body'>) => firstAttachmentName(n.body);

export type NotesView = 'list' | 'gallery';
const VIEW_KEY = 'aline.notesView';

/** List or gallery, remembered per device (browser storage is a convenience only). */
export function storedNotesView(): NotesView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'gallery' ? 'gallery' : 'list';
  } catch {
    return 'list';
  }
}

export function storeNotesView(v: NotesView): void {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    /* private mode or blocked storage: the choice is simply not remembered */
  }
}
