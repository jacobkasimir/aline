/**
 * Which local tables are synchronised, and how each field behaves.
 * Shared by the PWA (Dexie middleware, apply) and the server (merge).
 * This is the single place where sync-relevant field semantics are declared.
 */

/** Field merge policies. Every field not listed is `value` (conflict-checked). */
export type FieldPolicy =
  /** Plain value: concurrent different changes are a conflict. */
  | 'value'
  /** Bookkeeping timestamp: never a conflict, the larger value wins. */
  | 'max'
  /** Set once at creation; later differing values are ignored. */
  | 'immutable'
  /** Object of independent keys (e.g. metric values): merged key by key; same key changed differently = conflict. */
  | 'map';

export interface TableSyncConfig {
  /** Primary key property name in the local record. */
  key: string;
  /** Device-specific fields: never sent, never overwritten by remote data. */
  localFields: string[];
  policies: Record<string, FieldPolicy>;
}

const timestamps = { createdAt: 'immutable', updatedAt: 'max' } as const;

export const SYNC_TABLES = {
  settings: {
    key: 'id',
    // Per-device: permission state, own backup bookkeeping, first-run flow.
    localFields: ['notificationsEnabled', 'lastBackupAt', 'backupReminderDays', 'onboardingDone', 'haptics'],
    policies: { updatedAt: 'max', dismissedSuggestions: 'map' },
  },
  days: { key: 'date', localFields: [], policies: { updatedAt: 'max' } },
  projects: { key: 'id', localFields: [], policies: { ...timestamps } },
  tasks: { key: 'id', localFields: [], policies: { ...timestamps, occurrenceKey: 'immutable', seriesId: 'immutable', occurrenceDate: 'immutable' } },
  taskSeries: { key: 'id', localFields: [], policies: { ...timestamps, generatedThrough: 'max' } },
  // `notifiedAt` records that *this device* showed a notification. The business state (done, snoozed) is synced.
  reminders: { key: 'id', localFields: ['notifiedAt'], policies: { ...timestamps } },
  habitGroups: { key: 'id', localFields: ['collapsed'], policies: { ...timestamps } },
  habits: { key: 'id', localFields: [], policies: { ...timestamps } },
  habitLogs: { key: 'id', localFields: [], policies: { updatedAt: 'max', values: 'map', habitId: 'immutable', kind: 'immutable', date: 'immutable' } },
  noteFolders: { key: 'id', localFields: ['collapsed'], policies: { ...timestamps } },
  // `rev` is the local multi-tab edit counter; it is bumped locally when remote content arrives.
  notes: { key: 'id', localFields: ['rev'], policies: { ...timestamps, properties: 'map' } },
  noteTemplates: { key: 'id', localFields: [], policies: { ...timestamps, properties: 'map' } },
  categories: { key: 'id', localFields: [], policies: { ...timestamps } },
  transactions: { key: 'id', localFields: [], policies: { ...timestamps, occurrenceKey: 'immutable', recurringId: 'immutable' } },
  recurring: { key: 'id', localFields: [], policies: { ...timestamps, generatedThrough: 'max' } },
  planned: { key: 'id', localFields: [], policies: { updatedAt: 'max', occurrenceKey: 'immutable', recurringId: 'immutable', scheduledDate: 'immutable' } },
  budgets: { key: 'id', localFields: [], policies: { updatedAt: 'max', month: 'immutable', categoryId: 'immutable', currency: 'immutable' } },
  links: { key: 'id', localFields: [], policies: { createdAt: 'immutable', fromKey: 'immutable', toKey: 'immutable' } },
} satisfies Record<string, TableSyncConfig>;

export type SyncTable = keyof typeof SYNC_TABLES;
export const SYNC_TABLE_NAMES = Object.keys(SYNC_TABLES) as SyncTable[];

export function isSyncTable(name: string): name is SyncTable {
  return Object.prototype.hasOwnProperty.call(SYNC_TABLES, name);
}

export function tableConfig(table: SyncTable): TableSyncConfig {
  return SYNC_TABLES[table];
}

export function policyOf(table: SyncTable, field: string): FieldPolicy {
  return (SYNC_TABLES[table].policies as Record<string, FieldPolicy>)[field] ?? 'value';
}

/** Fields that never trigger an operation on their own (bookkeeping). */
export function isBookkeeping(table: SyncTable, field: string): boolean {
  const p = policyOf(table, field);
  return p === 'max' || field === 'createdAt';
}

export const entityKey = (table: string, id: string) => `${table}:${id}`;
