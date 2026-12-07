/**
 * New records for the MCP connector, shaped like the PWA's services create them
 * (src/db/services/{tasks,notes,habits,finance,links}.ts), minus device-local fields.
 * Pure logic: runs in Deno and in Node/Vitest.
 */
import type { FieldMap } from '../../../../shared/sync/protocol.ts';

export type Ids = { id: string; now: number };
export type ItemRef = { type: 'note' | 'task' | 'habit' | 'transaction'; id: string };

/** Copy of stableId from src/domain/ids.ts: src/ uses extensionless imports, which Deno cannot resolve. Keep in sync. */
export function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${parts.map((p) => p.replace(/[^A-Za-z0-9:._-]/g, '-')).join('_')}`;
}

const cleanTitle = (t: string) => t.trim().slice(0, 500);

export interface TaskInput {
  title: string;
  description?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  dueDate?: string;
  dueTime?: string;
  projectId?: string | null;
  tags?: string[];
  checklist?: { id: string; text: string; done: boolean }[];
}

export function newTask(input: TaskInput, { id, now }: Ids): FieldMap {
  const title = cleanTitle(input.title);
  if (!title) throw new Error('Titel fehlt');
  return {
    id,
    title,
    description: input.description ?? '',
    status: 'open',
    priority: input.priority ?? 'medium',
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.dueDate && input.dueTime ? { dueTime: input.dueTime } : {}),
    projectId: input.projectId ?? null,
    tags: input.tags ?? [],
    checklist: input.checklist ?? [],
    order: now,
    createdAt: now,
    updatedAt: now,
  };
}

export function newProject(name: string, { id, now }: Ids): FieldMap {
  return { id, name: name.trim() || 'Projekt', order: now, archived: false, createdAt: now, updatedAt: now };
}

export interface NoteInput {
  title?: string;
  folderId?: string | null;
  body?: string;
  properties?: Record<string, unknown>;
  tags?: string[];
}

export function newNote(input: NoteInput, { id, now }: Ids): FieldMap {
  return {
    id,
    title: (input.title ?? '').slice(0, 500),
    folderId: input.folderId ?? null,
    tags: input.tags ?? [],
    pinned: false,
    favorite: false,
    archived: false,
    body: input.body ?? '',
    properties: input.properties ?? {},
    createdAt: now,
    updatedAt: now,
  };
}

export function newNoteFolder(name: string, parentId: string | null, { id, now }: Ids): FieldMap {
  return { id, name: name.trim() || 'Ordner', parentId, order: now, archived: false, createdAt: now, updatedAt: now };
}

export interface HabitToolInput {
  name: string;
  description?: string;
  groupId?: string | null;
  icon?: string;
  startDate: string;
  endDate?: string;
  trackingType: 'binary' | 'numeric' | 'duration' | 'target';
  /** Metric name and unit for non-binary habits. */
  unit?: string;
  /** Daily target for the primary metric. */
  target?: number;
  schedule?: Record<string, unknown>;
}

export function newHabit(input: HabitToolInput, { id, now }: Ids): FieldMap {
  const metricId = `${id}-m1`;
  const metrics: FieldMap[] =
    input.trackingType === 'binary'
      ? []
      : [{ id: metricId, name: input.unit ?? 'Wert', kind: input.trackingType === 'duration' ? 'duration' : 'number', ...(input.unit ? { unit: input.unit } : {}), countsForCompletion: true }];
  const targets = metrics.length > 0 && input.target !== undefined ? { [metricId]: input.target } : {};
  return {
    id,
    name: input.name.trim() || 'Gewohnheit',
    description: input.description ?? '',
    groupId: input.groupId ?? null,
    icon: input.icon ?? '✓',
    startDate: input.startDate,
    ...(input.endDate ? { endDate: input.endDate } : {}),
    trackingType: input.trackingType,
    metrics,
    versions: [{ effectiveFrom: input.startDate, schedule: input.schedule ?? { kind: 'daily' }, targets, completionMode: 'all' }],
    pauses: [],
    order: now,
    archived: false,
    milestones: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Deterministic habit log ID, as in the PWA. */
export const habitLogId = (habitId: string, kind: 'day' | 'week', date: string) => `${habitId}|${kind}|${date}`;

const refKey = (r: ItemRef) => `${r.type}:${r.id}`;

export function newLink(from: ItemRef, to: ItemRef, now: number): FieldMap {
  const fromKey = refKey(from);
  const toKey = refKey(to);
  return { id: stableId('link', fromKey, toKey), from, to, fromKey, toKey, createdAt: now };
}

export interface TransactionInput {
  type: 'income' | 'expense';
  amountMinor: number;
  currency: string;
  title: string;
  categoryId: string | null;
  date: string;
  paymentMethod?: string;
  notes?: string;
}

export function newTransaction(input: TransactionInput, { id, now }: Ids): FieldMap {
  return {
    id,
    type: input.type,
    amountMinor: input.amountMinor,
    currency: input.currency,
    title: input.title.trim() || (input.type === 'income' ? 'Einnahme' : 'Ausgabe'),
    categoryId: input.categoryId,
    date: input.date,
    ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/** Converts a major-unit amount to integer minor units using the currency's decimal places. */
export function toMinor(amount: number, currency: string): number {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Der Betrag muss größer als 0 sein.');
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const minor = Math.round(amount * 10 ** digits);
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new Error('Ungültiger Betrag');
  return minor;
}
