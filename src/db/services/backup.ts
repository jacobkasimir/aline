import { db, now, SCHEMA_VERSION, TABLE_NAMES, type TableName } from '../db';
import { isDateKey } from '../../domain/dates';
import { isValidCurrency } from '../../domain/money';
import { legacyContentToMarkdown, type RefTitle } from '../../domain/legacyNotes';
import { isImageFileName, normaliseProperties } from '../../domain/markdown';
import { base64ToBytes, bytesToBase64, mimeForName } from '../../domain/attachments';
import type { NoteAttachment } from '../types';
import { rebuildWikiLinks } from './notes';
import { stripHtml } from '../../domain/safeUrl';
import { updateSettings } from './settings';

export const BACKUP_FORMAT = 'aline-backup';
export const BACKUP_FORMAT_VERSION = 1;
declare const __APP_VERSION__: string;
export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  counts: Record<string, number>;
  data: Record<string, unknown[]>;
  /**
   * Where note attachments are: 'inline' = `data.noteAttachments` with base64 `data`;
   * 'vault' = as files under `Anhänge/` next to this JSON in the vault ZIP. Missing in
   * backups from before schema 5 (no attachments).
   */
  attachments?: 'inline' | 'vault';
}

/** Tables included in backups (revisions are local recovery data but included for completeness). */
export const BACKUP_TABLES: TableName[] = TABLE_NAMES.filter((t) => t !== 'tombstones');

/**
 * Complete backup of all user data. Note attachments are binary and stored as base64 text
 * (`attachments: 'inline'`); the vault export instead writes them as files (`'vault'`).
 */
export async function createBackup(opts: { attachments?: 'inline' | 'vault' } = {}): Promise<BackupFile> {
  const mode = opts.attachments ?? 'inline';
  const tables = BACKUP_TABLES.filter((t) => mode === 'inline' || t !== 'noteAttachments');
  return db.transaction('r', tables.map((t) => db.table(t)), async () => {
    const data: Record<string, unknown[]> = {};
    const counts: Record<string, number> = {};
    for (const t of tables) {
      const rows = await db.table(t).toArray();
      data[t] = t === 'noteAttachments' ? (rows as NoteAttachment[]).map((a) => ({ ...a, data: bytesToBase64(a.data) })) : rows;
      counts[t] = data[t]!.length;
    }
    return { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, schemaVersion: SCHEMA_VERSION, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), counts, data, attachments: mode };
  });
}

export function backupFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `aline-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  counts: Record<string, number>;
  meta?: { exportedAt: string; appVersion: string; schemaVersion: number };
  /** Cleaned data, ready to write (only when ok). */
  data?: Record<string, Record<string, unknown>[]>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

type Check = (r: Record<string, unknown>) => string | null;

const requireId: Check = (r) => (isStr(r.id) && r.id.length > 0 ? null : 'ohne gültige ID');
const optDate = (k: string): Check => (r) => (r[k] === undefined || r[k] === null || isDateKey(r[k]) ? null : `ungültiges Datum in „${k}“`);
const reqDate = (k: string): Check => (r) => (isDateKey(r[k]) ? null : `ungültiges Datum in „${k}“`);
const money: Check = (r) => (Number.isSafeInteger(r.amountMinor) && isValidCurrency(r.currency) ? null : 'ungültiger Betrag oder Währung');

const CHECKS: Partial<Record<TableName, Check[]>> = {
  tasks: [requireId, (r) => (isStr(r.title) ? null : 'ohne Titel'), optDate('dueDate'), (r) => (r.status === 'open' || r.status === 'done' ? null : 'ungültiger Status')],
  taskSeries: [requireId, reqDate('anchorDate'), (r) => (isObj(r.rule) ? null : 'ohne Regel')],
  reminders: [requireId, reqDate('date'), (r) => (typeof r.nextAt === 'number' ? null : 'ohne Zeitpunkt')],
  habits: [requireId, reqDate('startDate'), (r) => (Array.isArray(r.versions) && r.versions.length > 0 ? null : 'ohne Konfiguration')],
  habitLogs: [requireId, reqDate('date'), (r) => (isStr(r.habitId) ? null : 'ohne Gewohnheit')],
  notes: [requireId, (r) => (isStr(r.body) || isObj(r.content) ? null : 'ohne Inhalt')],
  noteAttachments: [requireId, (r) => (isImageFileName(r.id as string) && !/[\\/]/.test(r.id as string) ? null : 'ungültiger Dateiname'), (r) => (isStr(r.data) || r.data instanceof Uint8Array ? null : 'ohne Daten')],
  transactions: [requireId, reqDate('date'), money, (r) => (r.type === 'income' || r.type === 'expense' ? null : 'ungültiger Typ')],
  recurring: [requireId, reqDate('anchorDate'), money],
  planned: [requireId, reqDate('dueDate'), (r) => (isStr(r.occurrenceKey) ? null : 'ohne Schlüssel')],
  budgets: [requireId, money],
  days: [reqDate('date')],
  settings: [(r) => (r.id === 'app' ? null : 'ungültige Einstellungen')],
};

/** Parses and validates a backup without touching the database. */
export function validateBackup(text: string): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['Die Datei ist kein gültiges JSON.'], warnings, counts: {} };
  }
  if (!isObj(parsed) || parsed.format !== BACKUP_FORMAT) return { ok: false, errors: ['Die Datei ist keine Aline-Sicherung.'], warnings, counts: {} };
  if (typeof parsed.formatVersion !== 'number' || parsed.formatVersion > BACKUP_FORMAT_VERSION) errors.push('Die Sicherung stammt aus einer neueren App-Version und kann nicht gelesen werden.');
  if (typeof parsed.schemaVersion !== 'number' || parsed.schemaVersion > SCHEMA_VERSION) errors.push('Das Datenbankschema der Sicherung ist neuer als diese App-Version.');
  if (!isObj(parsed.data)) errors.push('Die Sicherung enthält keine Daten.');
  if (errors.length) return { ok: false, errors, warnings, counts: {} };

  const data: Record<string, Record<string, unknown>[]> = {};
  const counts: Record<string, number> = {};
  const src = parsed.data as Record<string, unknown>;
  for (const t of BACKUP_TABLES) {
    const rows = src[t];
    if (rows === undefined) {
      data[t] = [];
      counts[t] = 0;
      continue;
    }
    if (!Array.isArray(rows)) {
      errors.push(`Tabelle „${t}“ ist beschädigt.`);
      continue;
    }
    const clean: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    rows.forEach((row, i) => {
      if (!isObj(row)) {
        errors.push(`${t} #${i + 1}: kein Objekt`);
        return;
      }
      for (const c of CHECKS[t] ?? [requireId]) {
        const msg = c(row);
        if (msg) {
          errors.push(`${t} #${i + 1}: ${msg}`);
          return;
        }
      }
      const key = String(t === 'days' ? row.date : row.id);
      if (ids.has(key)) {
        errors.push(`${t}: doppelte ID ${key}`);
        return;
      }
      ids.add(key);
      const copy = structuredClone(row);
      if (t === 'noteAttachments') {
        try {
          const bytes = copy.data instanceof Uint8Array ? copy.data : base64ToBytes(copy.data as string);
          copy.data = bytes;
          copy.size = bytes.byteLength;
          if (!isStr(copy.mime) || !copy.mime.startsWith('image/')) copy.mime = mimeForName(row.id as string);
          if (typeof copy.createdAt !== 'number') copy.createdAt = now();
        } catch {
          errors.push(`${t} #${i + 1}: beschädigte Bilddaten`);
          return;
        }
      }
      if (t === 'notes' || t === 'noteTemplates' || t === 'noteRevisions') {
        // Markdown is stored as text and rendered sanitised; only the shape is enforced here.
        if (isStr(copy.body)) copy.body = copy.body.slice(0, 2_000_000);
        if (copy.properties !== undefined) copy.properties = normaliseProperties(copy.properties);
        if (isStr(copy.title)) copy.title = stripHtml(copy.title);
      }
      clean.push(copy);
    });
    data[t] = clean;
    counts[t] = clean.length;
  }
  for (const t of Object.keys(src)) if (!BACKUP_TABLES.includes(t as TableName)) warnings.push(`Unbekannte Tabelle „${t}“ wird ignoriert.`);

  // Backups from before schema 4 contain block notes: convert them to Markdown like the database migration does.
  const titleOf = new Map<string, { title: string; linkable: boolean }>();
  for (const n of data.notes ?? []) titleOf.set(`note:${n.id}`, { title: String(n.title || 'Ohne Titel'), linkable: true });
  for (const x of data.tasks ?? []) titleOf.set(`task:${x.id}`, { title: String(x.title), linkable: true });
  for (const h of data.habits ?? []) titleOf.set(`habit:${h.id}`, { title: `Gewohnheit: ${String(h.name)}`, linkable: false });
  for (const x of data.transactions ?? []) titleOf.set(`transaction:${x.id}`, { title: `Buchung: ${String(x.title)}`, linkable: false });
  const resolveTitle: RefTitle = (ref) => titleOf.get(`${ref.type}:${ref.id}`) ?? null;
  let converted = 0;
  for (const t of ['notes', 'noteTemplates', 'noteRevisions']) {
    data[t] = (data[t] ?? []).map((r) => {
      if (isStr(r.body)) return { ...r, properties: r.properties ?? {} };
      converted++;
      const { body, properties } = legacyContentToMarkdown(r.content, resolveTitle);
      const { content, ...rest } = r;
      return t === 'noteRevisions' ? { ...rest, body, properties, legacyContent: content } : { ...rest, body, properties };
    });
  }
  if (converted) warnings.push(`${converted} Notizen/Vorlagen im alten Format werden in Markdown umgewandelt (Felder → Eigenschaften, Verweise → [[Links]]).`);

  // Referential checks (warnings: dangling references are handled gracefully by the UI).
  const idSet = (t: string) => new Set((data[t] ?? []).map((r) => r.id as string));
  const habits = idSet('habits');
  const orphanLogs = (data.habitLogs ?? []).filter((l) => !habits.has(l.habitId as string)).length;
  if (orphanLogs) warnings.push(`${orphanLogs} Gewohnheitseinträge verweisen auf fehlende Gewohnheiten und werden übersprungen.`);
  data.habitLogs = (data.habitLogs ?? []).filter((l) => habits.has(l.habitId as string));
  counts.habitLogs = data.habitLogs.length;
  const recurring = idSet('recurring');
  const orphanPlanned = (data.planned ?? []).filter((p) => !recurring.has(p.recurringId as string)).length;
  if (orphanPlanned) warnings.push(`${orphanPlanned} geplante Zahlungen ohne Vorlage werden übersprungen.`);
  data.planned = (data.planned ?? []).filter((p) => recurring.has(p.recurringId as string));
  counts.planned = data.planned.length;
  // Unique occurrence keys
  for (const t of ['tasks', 'transactions', 'planned']) {
    const seen = new Set<string>();
    for (const r of data[t] ?? []) {
      const k = r.occurrenceKey as string | undefined;
      if (!k) continue;
      if (seen.has(k)) errors.push(`${t}: doppelter Termin-Schlüssel ${k}`);
      seen.add(k);
    }
  }

  if (errors.length > 50) errors.splice(50, errors.length - 50, `… und ${errors.length - 50} weitere Fehler`);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts,
    meta: { exportedAt: String(parsed.exportedAt ?? ''), appVersion: String(parsed.appVersion ?? ''), schemaVersion: parsed.schemaVersion as number },
    data: errors.length ? undefined : data,
  };
}

/**
 * Full-replacement restore inside a single transaction. If anything fails the
 * transaction aborts and the existing data stays unchanged.
 */
export const SYNC_ACTIVE_MESSAGE =
  'Die Synchronisierung ist aktiv. Ersetzen oder Zurücksetzen würde auf allen Geräten deines Kontos Daten löschen. Melde dieses Gerät zuerst unter „Konto & Synchronisierung“ ab (deine Daten bleiben auf dem Gerät), oder nutze beim Import „Zusammenführen“.';

/** Restore and reset replace everything; with sync active that would propagate as mass deletions. */
async function assertSyncInactive() {
  const cfg = await db.syncState.get('config');
  if (cfg?.enabled) throw new Error(SYNC_ACTIVE_MESSAGE);
}

export async function restoreBackup(report: ValidationReport): Promise<void> {
  if (!report.ok || !report.data) throw new Error('Sicherung ist nicht gültig');
  await assertSyncInactive();
  const tables = TABLE_NAMES.map((t) => db.table(t));
  await db.transaction('rw', tables, async () => {
    for (const t of TABLE_NAMES) await db.table(t).clear();
    for (const t of BACKUP_TABLES) {
      const rows = report.data![t] ?? [];
      if (rows.length) await db.table(t).bulkAdd(rows);
    }
  });
  // Verify counts after commit.
  for (const t of BACKUP_TABLES) {
    const expected = report.data[t]?.length ?? 0;
    const actual = await db.table(t).count();
    if (expected !== actual) throw new Error(`Überprüfung fehlgeschlagen: ${t} (${actual}/${expected})`);
  }
  // Older backups have no wiki-link index yet.
  await rebuildWikiLinks();
}

export async function markBackupDone(): Promise<void> {
  await updateSettings({ lastBackupAt: now() });
}

/** Deletes all user data (strong confirmation required in the UI). */
export async function resetAllData(): Promise<void> {
  await assertSyncInactive();
  await db.transaction('rw', TABLE_NAMES.map((t) => db.table(t)), async () => {
    for (const t of TABLE_NAMES) await db.table(t).clear();
  });
}

// ---------------------------------------------------------------------------
// Non-destructive import ("Zusammenführen")
// ---------------------------------------------------------------------------

export interface MergeTableCount {
  /** New records that will be added. */
  add: number;
  /** Already present with exactly the same content. */
  identical: number;
  /** Same ID or same unique key, but different content: the local version is kept. */
  kept: number;
}

export interface MergeImportPlan {
  tables: Partial<Record<TableName, MergeTableCount>>;
  add: number;
  identical: number;
  kept: number;
}

/** Settings are a single local record: a merge never overwrites them. */
const MERGE_TABLES = BACKUP_TABLES.filter((t) => t !== 'settings');

function stable(v: unknown): unknown {
  if (v instanceof Uint8Array) return `bytes:${v.byteLength}`;
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) if ((v as Record<string, unknown>)[k] !== undefined) out[k] = stable((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}
const sameContent = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/** Natural keys that must stay unique besides the primary key (a second record would be a duplicate). */
function naturalKey(t: TableName, r: Record<string, unknown>): string | null {
  if ((t === 'tasks' || t === 'transactions' || t === 'planned') && typeof r.occurrenceKey === 'string') return `occ:${r.occurrenceKey}`;
  if (t === 'habitLogs') return `log:${String(r.habitId)}|${String(r.date)}`;
  return null;
}

async function computeMerge(report: ValidationReport): Promise<{ plan: MergeImportPlan; rows: Partial<Record<TableName, Record<string, unknown>[]>> }> {
  const plan: MergeImportPlan = { tables: {}, add: 0, identical: 0, kept: 0 };
  const rows: Partial<Record<TableName, Record<string, unknown>[]>> = {};
  for (const t of MERGE_TABLES) {
    const incoming = report.data![t] ?? [];
    if (!incoming.length) continue;
    const table = db.table(t);
    const pk = table.schema.primKey.keyPath as string;
    const local = (await table.toArray()) as Record<string, unknown>[];
    const byId = new Map(local.map((r) => [String(r[pk]), r]));
    const natural = new Set(local.map((r) => naturalKey(t, r)).filter((k): k is string => !!k));
    const count: MergeTableCount = { add: 0, identical: 0, kept: 0 };
    const add: Record<string, unknown>[] = [];
    for (const r of incoming) {
      const existing = byId.get(String(r[pk]));
      if (existing) {
        if (sameContent(existing, r)) count.identical++;
        else count.kept++;
        continue;
      }
      const nk = naturalKey(t, r);
      if (nk && natural.has(nk)) {
        count.kept++;
        continue;
      }
      if (nk) natural.add(nk);
      add.push(r);
      count.add++;
    }
    plan.tables[t] = count;
    plan.add += count.add;
    plan.identical += count.identical;
    plan.kept += count.kept;
    rows[t] = add;
  }
  return { plan, rows };
}

/** What a merge import would do, without changing anything. */
export async function planMergeImport(report: ValidationReport): Promise<MergeImportPlan> {
  if (!report.ok || !report.data) throw new Error('Sicherung ist nicht gültig');
  return (await computeMerge(report)).plan;
}

/**
 * Adds every record of the backup that this device does not have yet. Existing records are
 * never changed or deleted (if the backup holds a different version, the local one is kept),
 * so it is safe while synchronisation is active: the additions sync like any new entry.
 * Runs in one transaction: on failure nothing is added.
 */
export async function mergeBackup(report: ValidationReport): Promise<MergeImportPlan> {
  if (!report.ok || !report.data) throw new Error('Sicherung ist nicht gültig');
  const tables = MERGE_TABLES.map((t) => db.table(t));
  const plan = await db.transaction('rw', tables, async () => {
    const { plan, rows } = await computeMerge(report);
    for (const t of MERGE_TABLES) {
      const add = rows[t];
      if (add?.length) await db.table(t).bulkAdd(add);
    }
    return plan;
  });
  if (plan.add) await rebuildWikiLinks();
  return plan;
}
