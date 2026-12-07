import type { DateKey, MonthKey, WallTime } from '../domain/dates';
import type { RecurrenceRule } from '../domain/recurrence';
import type { NoteColor } from '../domain/noteColors';

/** Common timestamps (epoch ms, UTC instants). */
export interface Timestamps {
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type ThemePref = 'system' | 'light' | 'dark';
export type Accent = 'indigo' | 'teal' | 'plum' | 'slate';
export type DashboardWidget = 'focus' | 'habits' | 'finance' | 'upcoming' | 'reminders' | 'suggestions';
export type NavSection = 'today' | 'tasks' | 'habits' | 'finance' | 'notes' | 'insights' | 'settings';

export interface AppSettings {
  id: 'app';
  displayName: string;
  locale: string;
  language: 'de';
  currency: string;
  weekStart: number; // 0 = Monday … 6 = Sunday
  theme: ThemePref;
  accent: Accent;
  density: 'comfortable' | 'compact';
  timeFormat: '24h' | '12h';
  dashboardWidgets: { id: DashboardWidget; visible: boolean }[];
  mobileNav: NavSection[]; // up to 4; "More" is always appended
  notificationsEnabled: boolean;
  backupReminderDays: number; // 0 = off
  lastBackupAt: number | null;
  onboardingDone: boolean;
  privacyMode: boolean;
  budgetAutoCarry: boolean;
  demoData: boolean;
  dismissedSuggestions: Record<string, number>;
  /** Habit calendar: a tap checks/clears a day and a long press opens the menu (true), or the reverse (false). */
  habitOneTapCheck: boolean;
  /** Device preference: subtle vibration feedback on taps (Android; limited on iOS). */
  haptics: boolean;
  updatedAt: number;
}

export interface DayEntry {
  date: DateKey; // primary key
  intention: string;
  focusTaskIds: string[];
  /** The one main task of the day ("Heute im Fokus"). Mutually exclusive with `intention` in the UI. */
  mainTaskId?: string;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'open' | 'done';

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskProject extends Timestamps {
  id: string;
  name: string;
  order: number;
  archived: boolean;
}

export interface Task extends Timestamps {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  dueDate?: DateKey;
  dueTime?: WallTime;
  projectId: string | null; // null = Inbox
  tags: string[];
  checklist: ChecklistItem[];
  order: number;
  completedAt?: number;
  /** Recurring occurrence data. */
  seriesId?: string;
  occurrenceDate?: DateKey;
  occurrenceKey?: string; // unique: seriesId|occurrenceDate
  /** Occurrence was edited individually and is no longer updated by series edits. */
  detached?: boolean;
}

/** Template from which recurring task occurrences are generated. */
export interface TaskSeries extends Timestamps {
  id: string;
  title: string;
  description: string;
  priority: Priority;
  dueTime?: WallTime;
  projectId: string | null;
  tags: string[];
  checklist: ChecklistItem[];
  rule: RecurrenceRule;
  anchorDate: DateKey;
  /** Generated occurrences through this date (inclusive). */
  generatedThrough?: DateKey;
  /** Dates explicitly removed from the series. */
  exceptions: DateKey[];
  active: boolean;
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

export type ReminderSource = 'task' | 'habit' | 'note' | 'standalone';

export interface Reminder extends Timestamps {
  id: string;
  sourceType: ReminderSource;
  sourceId?: string;
  title: string;
  /** Local wall-clock date and time in `timeZone`. */
  date: DateKey;
  time: WallTime;
  timeZone: string;
  repeat?: RecurrenceRule;
  /** Next instant this reminder becomes due (epoch ms). Indexed. */
  nextAt: number;
  /** Wall date of the pending occurrence (for repeating reminders). */
  occurrenceDate: DateKey;
  snoozedUntil?: number;
  /** Last instant for which a system notification was shown. */
  notifiedAt?: number;
  status: 'active' | 'done';
}

// ---------------------------------------------------------------------------
// Habits
// ---------------------------------------------------------------------------

export interface HabitGroup extends Timestamps {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  collapsed: boolean;
  archived: boolean;
}

export type TrackingType = 'binary' | 'numeric' | 'duration' | 'target';
export type MetricKind = 'number' | 'duration' | 'text';

export interface HabitMetric {
  id: string;
  name: string;
  kind: MetricKind;
  unit?: string;
  /** Step for quick increments (number metrics). */
  step?: number;
  /** Counts towards completion when a target is set. */
  countsForCompletion: boolean;
}

export type HabitSchedule =
  | { kind: 'daily' }
  | { kind: 'weekdays'; days: number[] }
  | { kind: 'everyN'; n: number }
  | { kind: 'timesPerWeek'; times: number }
  | { kind: 'weeklyTarget'; metricId: string; target: number };

/** Effective-dated configuration. The version with the latest effectiveFrom ≤ date applies. */
export interface HabitVersion {
  effectiveFrom: DateKey;
  schedule: HabitSchedule;
  /** Daily targets per metric id (for metric-based habits). */
  targets: Record<string, number>;
  completionMode: 'all' | 'any';
}

export interface HabitPause {
  id: string;
  from: DateKey;
  to: DateKey; // inclusive
}

export interface Habit extends Timestamps {
  id: string;
  name: string;
  description: string;
  groupId: string | null;
  icon: string;
  color?: string;
  startDate: DateKey;
  endDate?: DateKey;
  preferredTime?: WallTime;
  trackingType: TrackingType;
  /** First metric is the primary metric. Binary habits may have only secondary metrics. */
  metrics: HabitMetric[];
  versions: HabitVersion[];
  pauses: HabitPause[];
  order: number;
  archived: boolean;
  milestones: number[]; // streak milestones, optional
  /** Two-day rule: a single missed period does not break the streak; two in a row do. */
  twoDayRule?: boolean;
  /** Optional habit loop (cue → routine → reward) and habit contract (sanction, accountability). */
  loop?: HabitLoop;
}

export interface HabitLoop {
  cue?: string;
  routine?: string;
  reward?: string;
  /** Show the reward as a message when today is checked. */
  showReward?: boolean;
  sanction?: string;
  /** Show the sanction as a message when today is marked as missed. */
  showSanction?: boolean;
  partner?: string;
}

/** Explicit day status set by the user. 'inProgress' = started, not finished yet. */
export type HabitOutcome = 'done' | 'inProgress' | 'failed' | 'skipped';

export interface HabitTimer {
  /** Epoch ms when the running segment started; undefined when paused. */
  runningSince?: number;
  /** Milliseconds accumulated in previous segments. */
  accumulatedMs: number;
  metricId: string;
}

/**
 * A log for one habit on one calendar day (kind 'day') or one week (kind 'week',
 * keyed by the week start). ID is deterministic: `${habitId}|${kind}|${date}`.
 */
export interface HabitLog {
  id: string;
  habitId: string;
  kind: 'day' | 'week';
  date: DateKey;
  /** Binary completion measurement. */
  completed?: boolean;
  /** Metric values; durations in seconds. */
  values: Record<string, number | string>;
  /** Explicit outcome override (recorded separately from measurements). */
  outcome?: HabitOutcome;
  note?: string;
  timer?: HabitTimer;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export interface NoteFolder extends Timestamps {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  collapsed: boolean;
  archived: boolean;
  defaultTemplateId?: string;
}

export type FieldType =
  | 'text'
  | 'multiline'
  | 'number'
  | 'currency'
  | 'date'
  | 'datetime'
  | 'checkbox'
  | 'select'
  | 'multiselect'
  | 'url'
  | 'reference';

export interface ItemRef {
  type: 'note' | 'task' | 'habit' | 'transaction';
  id: string;
}

export type FieldValue =
  | null
  | string
  | number
  | boolean
  | string[]
  | { amountMinor: number; currency: string }
  | ItemRef;

export interface NoteField {
  id: string;
  label: string;
  type: FieldType;
  value: FieldValue;
  help?: string;
  defaultValue?: FieldValue;
  required?: boolean;
  options?: { id: string; label: string }[];
  currency?: string;
}

export interface ListItem {
  id: string;
  text: string;
  checked?: boolean;
}

export type Block =
  | { id: string; type: 'paragraph'; text: string }
  | { id: string; type: 'heading'; text: string; level: 1 | 2 | 3 }
  | { id: string; type: 'bullet' | 'numbered' | 'checklist'; items: ListItem[] }
  | { id: string; type: 'quote'; text: string }
  | { id: string; type: 'divider' }
  | { id: string; type: 'code'; text: string }
  | { id: string; type: 'callout'; text: string }
  | { id: string; type: 'field'; field: NoteField }
  | { id: string; type: 'link'; target: ItemRef; label?: string }
  | { id: string; type: 'table'; rows: string[][] }
  | { id: string; type: 'section'; title: string; collapsed: boolean; children: Block[] };

export type BlockType = Block['type'];

/** Legacy (schema ≤ 3) block content. Only read by the v4 migration and when importing old backups. */
export interface NoteContent {
  version: 1;
  blocks: Block[];
}

/**
 * Obsidian-style property value (YAML frontmatter). Lists are string lists;
 * dates are ISO strings (YYYY-MM-DD or YYYY-MM-DDTHH:mm).
 */
export type PropertyValue = string | number | boolean | string[] | null;
export type NoteProperties = Record<string, PropertyValue>;

/**
 * A note is a Markdown document, like one `.md` file in an Obsidian vault:
 * `properties` is the YAML frontmatter, `body` the Markdown after it, `title` the file name.
 * `[[Wiki links]]` in the body point to notes or tasks by title.
 */
export interface Note extends Timestamps {
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
  archived: boolean;
  body: string;
  properties: NoteProperties;
  /** Colour label for the list (see domain/noteColors.ts); absent = none. */
  color?: NoteColor;
  /** Monotonic revision counter used to detect concurrent edits. */
  rev: number;
  templateId?: string;
}

export interface NoteTemplate extends Timestamps {
  id: string;
  name: string;
  title: string;
  body: string;
  properties: NoteProperties;
}

export interface NoteRevision {
  id: string;
  noteId: string;
  rev: number;
  title: string;
  body: string;
  properties: NoteProperties;
  savedAt: number;
  reason: 'periodic' | 'conflict' | 'restore' | 'migration';
  /** The original block content, kept when a note was converted to Markdown (v4 migration). */
  legacyContent?: NoteContent;
}

/**
 * A file embedded in notes (photo, sketch), stored locally in IndexedDB (schema v5).
 * Referenced from Markdown as `![[<id>]]`. Attachments are part of backups and the vault
 * export (`Anhänge/`), but are NOT synchronised between devices.
 */
export interface NoteAttachment {
  /** File name, unique (e.g. `bild-k3m9x2ab.jpg`). */
  id: string;
  mime: string;
  data: Uint8Array;
  size: number;
  width?: number;
  height?: number;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Finance
// ---------------------------------------------------------------------------

export type TxType = 'income' | 'expense';

export interface FinanceCategory extends Timestamps {
  id: string;
  name: string;
  kind: TxType;
  order: number;
  archived: boolean;
}

export interface Transaction extends Timestamps {
  id: string;
  type: TxType;
  /** Positive integer minor units. */
  amountMinor: number;
  currency: string;
  title: string;
  categoryId: string | null;
  date: DateKey;
  paymentMethod?: string;
  notes?: string;
  recurringId?: string;
  /** Present when created from a planned recurring occurrence. Unique. */
  occurrenceKey?: string;
}

export interface RecurringTransaction extends Timestamps {
  id: string;
  type: TxType;
  title: string;
  amountMinor: number;
  currency: string;
  categoryId: string | null;
  paymentMethod?: string;
  rule: RecurrenceRule;
  anchorDate: DateKey;
  isSubscription: boolean;
  /** Post automatically when due instead of awaiting confirmation. */
  autoPost: boolean;
  /** Days before the next payment to show a cancellation hint (subscriptions). */
  cancelReminderDays?: number;
  generatedThrough?: DateKey;
  active: boolean;
}

export interface PlannedOccurrence {
  id: string;
  recurringId: string;
  /** Unique: recurringId|scheduledDate */
  occurrenceKey: string;
  scheduledDate: DateKey;
  /** May differ from scheduledDate after rescheduling. */
  dueDate: DateKey;
  amountMinor: number;
  currency: string;
  status: 'planned' | 'confirmed' | 'skipped';
  transactionId?: string;
  updatedAt: number;
}

export interface Budget {
  /** `${month}|${categoryId ?? 'overall'}|${currency}` */
  id: string;
  month: MonthKey;
  categoryId: string | null;
  amountMinor: number;
  currency: string;
  /** Warn when usage reaches this percentage. */
  warnAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Cross-cutting
// ---------------------------------------------------------------------------

export interface EntityLink {
  id: string;
  from: ItemRef;
  to: ItemRef;
  fromKey: string; // `${type}:${id}`
  toKey: string;
  createdAt: number;
  /** 'wikilink': maintained automatically from `[[…]]` in a note body. Absent: created by hand. */
  origin?: 'wikilink';
}

export interface Tombstone {
  id: string; // `${table}:${recordId}`
  table: string;
  recordId: string;
  deletedAt: number;
}
