import { db, now, TABLE_NAMES } from '../db';
import type { Habit, HabitGroup, NoteProperties, NoteTemplate } from '../types';
import { uuid } from '../../domain/ids';
import { addDays, type DateKey } from '../../domain/dates';
import { ensureDefaultCategories, generatePlanned } from './finance';
import { updateSettings } from './settings';
import { generateSeriesOccurrences } from './tasks';
import { rebuildWikiLinks } from './notes';

/** Starter templates as Markdown with Obsidian-style properties. {{date}} / {{time}} / {{title}} are filled in on creation. */
export const STARTER_NOTE_TEMPLATES: { key: string; name: string; title: string; properties: NoteProperties; body: string }[] = [
  { key: 'journal', name: 'Tagebuch', title: 'Tagebuch {{date}}', properties: { datum: '{{date}}', stimmung: '' }, body: '## Was war heute wichtig?\n\n\n## Wofür bin ich dankbar?\n\n- \n\n## Morgen\n\n- [ ] \n' },
  { key: 'meeting', name: 'Besprechung', title: 'Besprechung {{date}}', properties: { termin: '{{date}}T{{time}}', teilnehmende: [], aufgabe: '' }, body: '## Agenda\n\n1. \n\n## Notizen\n\n\n## Nächste Schritte\n\n- [ ] \n' },
  { key: 'project', name: 'Projekt', title: 'Projekt', properties: { status: 'Geplant', deadline: '', priorität: 'Mittel', budget: '' }, body: '## Beschreibung\n\n\n## Checkliste\n\n- [ ] \n\n## Verwandte Notizen\n\n- [[ ]]\n' },
  { key: 'learning', name: 'Lernzusammenfassung', title: 'Lernzusammenfassung', properties: { kurs: '', datum: '{{date}}' }, body: '## Kernaussagen\n\n- \n\n## Offene Fragen\n\n- \n\n> [!note] In einem Satz\n> \n' },
  { key: 'book', name: 'Buchnotizen', title: 'Buch', properties: { 'autor:in': '', bewertung: 0, 'gelesen am': '' }, body: '## Zusammenfassung\n\n\n## Zitate\n\n> \n' },
  { key: 'purchase', name: 'Kaufplanung', title: 'Kaufplanung', properties: { budget: '', link: '', entscheidung: 'Offen' }, body: '## Optionen\n\n| Produkt | Preis | Notiz |\n| --- | --- | --- |\n|  |  |  |\n\n## Pro & Contra\n\n- \n' },
];

export async function installNoteTemplates(keys: string[]): Promise<void> {
  const ts = now();
  const rows: NoteTemplate[] = STARTER_NOTE_TEMPLATES.filter((t) => keys.includes(t.key)).map((t) => ({ id: uuid(), name: t.name, title: t.title, body: t.body, properties: { ...t.properties }, createdAt: ts, updatedAt: ts }));
  await db.noteTemplates.bulkAdd(rows);
}

export const STARTER_HABITS: { key: string; name: string; group: string; icon: string; build: (start: DateKey) => Omit<Habit, 'id' | 'groupId' | 'createdAt' | 'updatedAt' | 'order'> }[] = [
  {
    key: 'water', name: 'Wasser trinken', group: 'Gesundheit', icon: 'droplet',
    build: (start) => {
      const m = { id: uuid(), name: 'Menge', kind: 'number' as const, unit: 'l', step: 0.25, countsForCompletion: true };
      return { name: 'Wasser trinken', description: '', icon: 'droplet', startDate: start, trackingType: 'target', metrics: [m], versions: [{ effectiveFrom: start, schedule: { kind: 'daily' }, targets: { [m.id]: 2.5 }, completionMode: 'all' }], pauses: [], archived: false, milestones: [] };
    },
  },
  {
    key: 'meditate', name: 'Meditieren', group: 'Gesundheit', icon: 'leaf',
    build: (start) => ({ name: 'Meditieren', description: '', icon: 'leaf', startDate: start, trackingType: 'binary', metrics: [], versions: [{ effectiveFrom: start, schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' }], pauses: [], archived: false, milestones: [] }),
  },
  {
    key: 'read', name: 'Lesen', group: 'Lernen', icon: 'book-open',
    build: (start) => {
      const m = { id: uuid(), name: 'Seiten', kind: 'number' as const, unit: 'Seiten', step: 5, countsForCompletion: true };
      return { name: 'Lesen', description: '', icon: 'book-open', startDate: start, trackingType: 'numeric', metrics: [m], versions: [{ effectiveFrom: start, schedule: { kind: 'daily' }, targets: { [m.id]: 20 }, completionMode: 'all' }], pauses: [], archived: false, milestones: [] };
    },
  },
  {
    key: 'workout', name: 'Training', group: 'Gesundheit', icon: 'dumbbell',
    build: (start) => {
      const m = { id: uuid(), name: 'Dauer', kind: 'duration' as const, countsForCompletion: true };
      return { name: 'Training', description: '', icon: 'dumbbell', startDate: start, trackingType: 'duration', metrics: [m, { id: uuid(), name: 'Übungen', kind: 'number', countsForCompletion: false }, { id: uuid(), name: 'Notiz', kind: 'text', countsForCompletion: false }], versions: [{ effectiveFrom: start, schedule: { kind: 'timesPerWeek', times: 3 }, targets: { [m.id]: 1800 }, completionMode: 'all' }], pauses: [], archived: false, milestones: [] };
    },
  },
  {
    key: 'study', name: 'Lernen', group: 'Lernen', icon: 'graduation-cap',
    build: (start) => {
      const m = { id: uuid(), name: 'Dauer', kind: 'duration' as const, countsForCompletion: true };
      return { name: 'Lernen', description: '', icon: 'graduation-cap', startDate: start, trackingType: 'duration', metrics: [m], versions: [{ effectiveFrom: start, schedule: { kind: 'weekdays', days: [0, 1, 2, 3, 4] }, targets: { [m.id]: 3600 }, completionMode: 'all' }], pauses: [], archived: false, milestones: [] };
    },
  },
];

export async function installStarterHabits(keys: string[], today: DateKey, idPrefix = ''): Promise<void> {
  await db.transaction('rw', db.habits, db.habitGroups, async () => {
    const groups = await db.habitGroups.toArray();
    const ts = now();
    let order = ts;
    for (const s of STARTER_HABITS.filter((x) => keys.includes(x.key))) {
      let g = groups.find((x) => x.name === s.group && x.parentId === null);
      if (!g) {
        g = { id: idPrefix + uuid(), name: s.group, parentId: null, order: order++, collapsed: false, archived: false, createdAt: ts, updatedAt: ts } satisfies HabitGroup;
        groups.push(g);
        await db.habitGroups.add(g);
      }
      await db.habits.add({ ...s.build(today), id: idPrefix + uuid(), groupId: g.id, order: order++, createdAt: ts, updatedAt: ts });
    }
  });
}

// ---------------------------------------------------------------------------
// Demo data — explicitly enabled, clearly marked (id prefix "demo-"), removable.
// ---------------------------------------------------------------------------

export const DEMO_PREFIX = 'demo-';

export async function loadDemoData(today: DateKey): Promise<void> {
  await ensureDefaultCategories();
  const ts = now();
  const d = (n: number) => addDays(today, n);
  const id = () => DEMO_PREFIX + uuid();
  const projectId = id();
  await db.transaction('rw', [db.projects, db.tasks, db.taskSeries, db.notes, db.noteFolders, db.transactions, db.recurring, db.categories], async () => {
    await db.projects.add({ id: projectId, name: 'Demo: Umzug', order: ts, archived: false, createdAt: ts, updatedAt: ts });
    const tasks: [string, number | null, 'low' | 'medium' | 'high' | 'urgent', string | null][] = [
      ['Demo: Mietvertrag unterschreiben', -2, 'high', projectId],
      ['Demo: Umzugskartons besorgen', 0, 'medium', projectId],
      ['Demo: Strom ummelden', 3, 'medium', projectId],
      ['Demo: Ideen für Wochenende sammeln', null, 'low', null],
    ];
    for (const [title, off, prio, pid] of tasks) await db.tasks.add({ id: id(), title, description: '', status: 'open', priority: prio, ...(off !== null ? { dueDate: d(off) } : {}), projectId: pid, tags: ['demo'], checklist: [], order: ts, createdAt: ts, updatedAt: ts });
    await db.taskSeries.add({ id: id(), title: 'Demo: Wochenplanung', description: '', priority: 'medium', projectId: null, tags: ['demo'], checklist: [], rule: { freq: 'weekly', interval: 1, byWeekday: [0] }, anchorDate: d(0), exceptions: [], active: true, createdAt: ts, updatedAt: ts });
    const folderId = id();
    await db.noteFolders.add({ id: folderId, name: 'Demo-Notizen', parentId: null, order: ts, collapsed: false, archived: false, createdAt: ts, updatedAt: ts });
    await db.notes.add({
      id: id(), title: 'Demo: Neue Website', folderId, tags: ['demo'], pinned: true, favorite: false, archived: false, rev: 1, createdAt: ts, updatedAt: ts,
      properties: { status: 'In Arbeit', deadline: d(30), priorität: 'Hoch' },
      body: '## Beschreibung\n\nNeue Website für den Umzug planen. Zugehörige Aufgabe: [[Demo: Umzugskartons besorgen]].\n\n## Checkliste\n\n- [x] Domain prüfen\n- [ ] Texte schreiben\n- [ ] Fotos auswählen\n\n## Verwandte Notizen\n\n- [[Demo: Ideen]]\n',
    });
    await db.notes.add({
      id: id(), title: 'Demo: Ideen', folderId, tags: ['demo'], pinned: false, favorite: false, archived: false, rev: 1, createdAt: ts, updatedAt: ts,
      properties: {},
      body: 'Sammlung für das Wochenende. Zurück zu [[Demo: Neue Website]].\n\n- Markt besuchen\n- **Freunde** einladen\n',
    });
    const cats = await db.categories.toArray();
    const cat = (name: string) => cats.find((c) => c.name === name)?.id ?? null;
    const txs: [string, 'income' | 'expense', number, string, number][] = [
      ['Demo: Gehalt', 'income', 280000, 'Gehalt', -10],
      ['Demo: Wocheneinkauf', 'expense', 6435, 'Lebensmittel', -3],
      ['Demo: Bahnticket', 'expense', 4900, 'Mobilität', -8],
      ['Demo: Kino', 'expense', 2400, 'Freizeit', -1],
    ];
    for (const [title, type, amt, c, off] of txs) await db.transactions.add({ id: id(), type, amountMinor: amt, currency: 'EUR', title, categoryId: cat(c), date: d(off), createdAt: ts, updatedAt: ts });
    await db.recurring.add({ id: id(), type: 'expense', title: 'Demo: Streaming-Abo', amountMinor: 1299, currency: 'EUR', categoryId: cat('Abos & Verträge'), rule: { freq: 'monthly', interval: 1 }, anchorDate: d(4), isSubscription: true, autoPost: false, cancelReminderDays: 7, active: true, createdAt: ts, updatedAt: ts });
    await db.recurring.add({ id: id(), type: 'expense', title: 'Demo: Miete', amountMinor: 95000, currency: 'EUR', categoryId: cat('Wohnen'), rule: { freq: 'monthly', interval: 1 }, anchorDate: d(2), isSubscription: false, autoPost: false, active: true, createdAt: ts, updatedAt: ts });
  });
  await installStarterHabits(['water', 'read', 'workout'], addDays(today, -14), DEMO_PREFIX);
  await generateSeriesOccurrences(today);
  await generatePlanned(today);
  await rebuildWikiLinks();
  await updateSettings({ demoData: true });
}

/** Removes every record created as demo data (and records derived from demo templates). */
export async function removeDemoData(): Promise<void> {
  await db.transaction('rw', TABLE_NAMES.map((t) => db.table(t)), async () => {
    for (const t of TABLE_NAMES) {
      await db.table(t).filter((r: Record<string, unknown>) => {
        const vals = [r.id, r.seriesId, r.recurringId, r.habitId, r.projectId, r.groupId, r.folderId].filter((v): v is string => typeof v === 'string');
        return vals.some((v) => v.startsWith(DEMO_PREFIX));
      }).delete();
    }
  });
  await updateSettings({ demoData: false });
}
