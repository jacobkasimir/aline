import Dexie, { type Table } from 'dexie';
import type {
  AppSettings,
  Budget,
  DayEntry,
  EntityLink,
  FinanceCategory,
  Habit,
  HabitGroup,
  HabitLog,
  Note,
  NoteAttachment,
  NoteFolder,
  NoteRevision,
  NoteTemplate,
  PlannedOccurrence,
  RecurringTransaction,
  Reminder,
  Task,
  TaskProject,
  TaskSeries,
  Tombstone,
  Transaction,
} from './types';
import type { SyncConflict } from '../../shared/sync/protocol.ts';
import { syncOutboxMiddleware, type OutboxRow, type SyncStateRow } from '../sync/outbox';
import { migrateNotesToMarkdown } from './migrations/v4-markdown-notes';

export const DB_NAME = 'aline';
export const SCHEMA_VERSION = 5;

/**
 * Schema history. Never edit an existing version's definition — add a new
 * version with an upgrade function instead. Booleans and nulls are not
 * indexable in IndexedDB, so such fields are filtered in memory.
 */
export const SCHEMA_V1 = {
  settings: 'id',
  days: 'date',
  projects: 'id, order',
  tasks: 'id, status, dueDate, projectId, *tags, seriesId, &occurrenceKey, updatedAt',
  taskSeries: 'id',
  reminders: 'id, nextAt, status, [sourceType+sourceId]',
  habitGroups: 'id, parentId, order',
  habits: 'id, groupId, order',
  habitLogs: 'id, habitId, date, [habitId+date]',
  noteFolders: 'id, parentId, order',
  notes: 'id, folderId, updatedAt, *tags',
  noteTemplates: 'id',
  noteRevisions: 'id, noteId, savedAt',
  categories: 'id, kind, order',
  transactions: 'id, date, type, categoryId, &occurrenceKey, recurringId',
  recurring: 'id',
  planned: 'id, &occurrenceKey, recurringId, dueDate, status',
  budgets: 'id, month',
  links: 'id, fromKey, toKey',
  tombstones: 'id, deletedAt',
};

export const SCHEMA_V2 = {
  ...SCHEMA_V1,
  // v2: index transactions by updatedAt (insights) and notes by createdAt (weekly review).
  transactions: 'id, date, type, categoryId, &occurrenceKey, recurringId, updatedAt',
  notes: 'id, folderId, updatedAt, createdAt, *tags',
};

/**
 * v3: local-only sync bookkeeping. No existing table or record changes.
 * These tables are never part of backups, resets or synchronisation itself.
 */
export const SYNC_META_SCHEMA = {
  syncOutbox: '++seq, entityKey, opId',
  syncState: 'key',
  syncConflicts: 'id',
  syncRevs: 'key',
};
export const SCHEMA_V3 = { ...SCHEMA_V2, ...SYNC_META_SCHEMA };

/**
 * v5: note attachments (photos, sketches) as binary data, keyed by file name.
 * Local user data: part of backups and resets, but deliberately not a sync table
 * (see shared/sync/schema.ts — SYNC_TABLES is an explicit list).
 */
export const ATTACHMENT_SCHEMA = { noteAttachments: 'id, createdAt' };
export const SCHEMA_V5 = { ...SCHEMA_V3, ...ATTACHMENT_SCHEMA };

export class AlineDB extends Dexie {
  settings!: Table<AppSettings, string>;
  days!: Table<DayEntry, string>;
  projects!: Table<TaskProject, string>;
  tasks!: Table<Task, string>;
  taskSeries!: Table<TaskSeries, string>;
  reminders!: Table<Reminder, string>;
  habitGroups!: Table<HabitGroup, string>;
  habits!: Table<Habit, string>;
  habitLogs!: Table<HabitLog, string>;
  noteFolders!: Table<NoteFolder, string>;
  notes!: Table<Note, string>;
  noteTemplates!: Table<NoteTemplate, string>;
  noteRevisions!: Table<NoteRevision, string>;
  noteAttachments!: Table<NoteAttachment, string>;
  categories!: Table<FinanceCategory, string>;
  transactions!: Table<Transaction, string>;
  recurring!: Table<RecurringTransaction, string>;
  planned!: Table<PlannedOccurrence, string>;
  budgets!: Table<Budget, string>;
  links!: Table<EntityLink, string>;
  tombstones!: Table<Tombstone, string>;
  syncOutbox!: Table<OutboxRow, number>;
  syncState!: Table<SyncStateRow, string>;
  syncConflicts!: Table<SyncConflict, string>;
  syncRevs!: Table<{ key: string; rev: number }, string>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores(SCHEMA_V1);
    this.version(2)
      .stores(SCHEMA_V2)
      .upgrade(async (tx) => {
        // Backfill fields that older records may lack.
        await tx.table('notes').toCollection().modify((n: Partial<Note>) => {
          if (typeof n.rev !== 'number') n.rev = 1;
          if (!n.createdAt) n.createdAt = n.updatedAt ?? Date.now();
        });
        await tx.table('budgets').toCollection().modify((b: Partial<Budget>) => {
          if (typeof b.warnAt !== 'number') b.warnAt = 80;
        });
      });
    this.version(3).stores(SCHEMA_V3);
    // v4: notes become Markdown documents (Obsidian style). No index changes.
    this.version(4).stores(SCHEMA_V3).upgrade(migrateNotesToMarkdown);
    // v5: new table for note attachments. No existing table or record changes.
    this.version(5).stores(SCHEMA_V5);
    this.use(syncOutboxMiddleware);
  }
}

/** User data tables (backup, reset, search). The sync bookkeeping tables are deliberately not included. */
const USER_SCHEMA = { ...SCHEMA_V2, ...ATTACHMENT_SCHEMA };
export const TABLE_NAMES = Object.keys(USER_SCHEMA) as (keyof typeof USER_SCHEMA)[];
export type TableName = (typeof TABLE_NAMES)[number];

export let db = new AlineDB();

/** For tests: replace the database instance. */
export function __setDb(next: AlineDB) {
  db = next;
}

export function now(): number {
  return Date.now();
}
