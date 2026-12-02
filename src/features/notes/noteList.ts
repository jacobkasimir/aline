/**
 * Notes list like Apple Notes: "Angeheftet" first, then sections by last change
 * (Heute, Gestern, Letzte 7 Tage, Letzte 30 Tage, then months of this year, then years).
 * Pure functions; `now` and `locale` are parameters so they are testable.
 */
import type { Note } from '../../db/types';
import { firstAttachmentName, markdownPlainText } from '../../domain/markdown';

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

export function groupNotes<T extends Pick<Note, 'pinned' | 'updatedAt'>>(notes: T[], now: Date, locale = 'de-DE'): NoteSection<T>[] {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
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
    const d = daysAgo(n.updatedAt, now);
    const date = new Date(n.updatedAt);
    if (d <= 0) push('today', 'Heute', n);
    else if (d === 1) push('yesterday', 'Gestern', n);
    else if (d <= 7) push('week', 'Letzte 7 Tage', n);
    else if (d <= 30) push('month', 'Letzte 30 Tage', n);
    else if (date.getFullYear() === now.getFullYear()) push(`m-${date.getMonth()}`, month.format(date), n);
    else push(`y-${date.getFullYear()}`, String(date.getFullYear()), n);
  }
  return sections;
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
