import { db, now } from '../db';
import type { Budget, FinanceCategory, PlannedOccurrence, RecurringTransaction, Transaction, TxType } from '../types';
import { addDays, addMonthKey, type DateKey, type MonthKey } from '../../domain/dates';
import { normalizeRule, occurrenceKey, occurrencesBetween } from '../../domain/recurrence';
import { assertSafeMinor, isValidCurrency } from '../../domain/money';
import { budgetId } from '../../domain/finance';
import { stableId, uuid } from '../../domain/ids';
import { deleteLinksFor } from './links';

export const PLANNED_HORIZON_DAYS = 45;

export const DEFAULT_CATEGORIES: { name: string; kind: TxType }[] = [
  { name: 'Gehalt', kind: 'income' },
  { name: 'Sonstige Einnahmen', kind: 'income' },
  { name: 'Wohnen', kind: 'expense' },
  { name: 'Lebensmittel', kind: 'expense' },
  { name: 'Mobilität', kind: 'expense' },
  { name: 'Freizeit', kind: 'expense' },
  { name: 'Abos & Verträge', kind: 'expense' },
  { name: 'Gesundheit', kind: 'expense' },
  { name: 'Sonstiges', kind: 'expense' },
];

export async function ensureDefaultCategories(): Promise<void> {
  await db.transaction('rw', db.categories, async () => {
    if ((await db.categories.count()) > 0) return;
    const ts = now();
    await db.categories.bulkAdd(DEFAULT_CATEGORIES.map((c, i) => ({ id: stableId('cat-default', String(i)), name: c.name, kind: c.kind, order: i, archived: false, createdAt: ts, updatedAt: ts })));
  });
}

export async function createCategory(name: string, kind: TxType): Promise<FinanceCategory> {
  const ts = now();
  const c: FinanceCategory = { id: uuid(), name: name.trim() || 'Kategorie', kind, order: ts, archived: false, createdAt: ts, updatedAt: ts };
  await db.categories.add(c);
  return c;
}

export async function updateCategory(id: string, patch: Partial<FinanceCategory>): Promise<void> {
  await db.categories.update(id, { ...patch, updatedAt: now() });
}

/** Deletes a category, reassigning its transactions, templates and budgets explicitly. */
export async function deleteCategory(id: string, moveTo: string | null): Promise<void> {
  await db.transaction('rw', [db.categories, db.transactions, db.recurring, db.budgets], async () => {
    await db.transactions.where('categoryId').equals(id).modify({ categoryId: moveTo });
    await db.recurring.toCollection().modify((r) => {
      if (r.categoryId === id) r.categoryId = moveTo;
    });
    await db.budgets.toCollection().filter((b) => b.categoryId === id).delete();
    await db.categories.delete(id);
  });
}

export interface TxInput {
  type: TxType;
  amountMinor: number;
  currency: string;
  title: string;
  categoryId: string | null;
  date: DateKey;
  paymentMethod?: string;
  notes?: string;
}

function validateTx(i: TxInput) {
  assertSafeMinor(i.amountMinor);
  if (i.amountMinor <= 0) throw new Error('Der Betrag muss größer als 0 sein.');
  if (!isValidCurrency(i.currency)) throw new Error('Ungültige Währung');
}

export async function createTransaction(input: TxInput, extra: Partial<Transaction> = {}): Promise<Transaction> {
  validateTx(input);
  const ts = now();
  const t: Transaction = { id: uuid(), ...input, title: input.title.trim() || (input.type === 'income' ? 'Einnahme' : 'Ausgabe'), ...extra, createdAt: ts, updatedAt: ts };
  if (!t.paymentMethod) delete t.paymentMethod;
  if (!t.notes) delete t.notes;
  await db.transactions.add(t);
  return t;
}

export async function updateTransaction(id: string, patch: Partial<TxInput>): Promise<void> {
  await db.transaction('rw', db.transactions, async () => {
    const t = await db.transactions.get(id);
    if (!t) throw new Error('Buchung nicht gefunden');
    const next = { ...t, ...patch, updatedAt: now() };
    validateTx(next);
    await db.transactions.put(next);
  });
}

export async function duplicateTransaction(id: string, date: DateKey): Promise<Transaction | undefined> {
  const t = await db.transactions.get(id);
  if (!t) return undefined;
  return createTransaction({ type: t.type, amountMinor: t.amountMinor, currency: t.currency, title: t.title, categoryId: t.categoryId, date, paymentMethod: t.paymentMethod, notes: t.notes });
}

export async function deleteTransactions(ids: string[]): Promise<{ txs: Transaction[]; planned: PlannedOccurrence[] }> {
  return db.transaction('rw', [db.transactions, db.planned, db.links], async () => {
    const txs = (await db.transactions.bulkGet(ids)).filter((t): t is Transaction => !!t);
    const planned: PlannedOccurrence[] = [];
    for (const t of txs) {
      await deleteLinksFor({ type: 'transaction', id: t.id });
      if (t.occurrenceKey) {
        const occ = await db.planned.where('occurrenceKey').equals(t.occurrenceKey).first();
        if (occ) {
          planned.push(occ);
          // The planned occurrence goes back to awaiting confirmation.
          await db.planned.put({ ...occ, status: 'planned', transactionId: undefined, updatedAt: now() });
        }
      }
    }
    await db.transactions.bulkDelete(txs.map((t) => t.id));
    return { txs, planned };
  });
}

export async function restoreTransactions(snap: { txs: Transaction[]; planned: PlannedOccurrence[] }): Promise<void> {
  await db.transaction('rw', db.transactions, db.planned, async () => {
    await db.transactions.bulkPut(snap.txs);
    await db.planned.bulkPut(snap.planned);
  });
}

// ---------------------------------------------------------------------------
// Recurring templates and planned occurrences
// ---------------------------------------------------------------------------

export type RecurringInput = Omit<RecurringTransaction, 'id' | 'createdAt' | 'updatedAt' | 'generatedThrough' | 'active'>;

export async function createRecurring(input: RecurringInput, today: DateKey): Promise<RecurringTransaction> {
  validateTx({ ...input, date: input.anchorDate });
  const ts = now();
  const r: RecurringTransaction = { ...input, rule: normalizeRule(input.rule), id: uuid(), active: true, createdAt: ts, updatedAt: ts };
  await db.recurring.add(r);
  await generatePlanned(today);
  return r;
}

/**
 * Updates a template. Already planned (unconfirmed) future occurrences are
 * regenerated; confirmed transactions are never changed.
 */
export async function updateRecurring(id: string, patch: Partial<RecurringInput> & { active?: boolean }, today: DateKey): Promise<void> {
  await db.transaction('rw', db.recurring, db.planned, async () => {
    const r = await db.recurring.get(id);
    if (!r) return;
    const next = { ...r, ...patch, rule: normalizeRule(patch.rule ?? r.rule), updatedAt: now() };
    validateTx({ ...next, date: next.anchorDate });
    const stale = (await db.planned.where('recurringId').equals(id).toArray()).filter((o) => o.status === 'planned' && o.scheduledDate >= today);
    await db.planned.bulkDelete(stale.map((o) => o.id));
    // Regenerate from today; past occurrences that still await confirmation stay as they are.
    if (r.generatedThrough && r.generatedThrough >= today) next.generatedThrough = addDays(today, -1);
    await db.recurring.put(next);
  });
  await generatePlanned(today);
}

export async function deleteRecurring(id: string): Promise<void> {
  await db.transaction('rw', db.recurring, db.planned, async () => {
    await db.planned.where('recurringId').equals(id).filter((o) => o.status === 'planned').delete();
    await db.recurring.delete(id);
  });
}

/**
 * Creates planned occurrences up to the horizon. Idempotent thanks to the
 * unique occurrenceKey index and an existence check in one transaction.
 * Auto-posting templates confirm occurrences whose due date has arrived.
 */
export async function generatePlanned(today: DateKey): Promise<{ created: number; posted: number }> {
  const horizon = addDays(today, PLANNED_HORIZON_DAYS);
  let created = 0;
  let posted = 0;
  await db.transaction('rw', db.recurring, db.planned, db.transactions, async () => {
    for (const r of await db.recurring.toArray()) {
      if (!r.active) continue;
      const from = r.generatedThrough ? addDays(r.generatedThrough, 1) : r.anchorDate;
      if (from <= horizon) {
        for (const d of occurrencesBetween(r.rule, r.anchorDate, from, horizon, 500)) {
          const key = occurrenceKey(r.id, d);
          if (await db.planned.where('occurrenceKey').equals(key).count()) continue;
          await db.planned.add({ id: stableId('pl', r.id, d), recurringId: r.id, occurrenceKey: key, scheduledDate: d, dueDate: d, amountMinor: r.amountMinor, currency: r.currency, status: 'planned', updatedAt: now() });
          created++;
        }
        await db.recurring.update(r.id, { generatedThrough: horizon });
      }
      if (r.autoPost) {
        const due = (await db.planned.where('recurringId').equals(r.id).toArray()).filter((o) => o.status === 'planned' && o.dueDate <= today);
        for (const o of due) {
          await confirmInner(o, r, {});
          posted++;
        }
      }
    }
  });
  return { created, posted };
}

async function confirmInner(o: PlannedOccurrence, r: RecurringTransaction, overrides: { amountMinor?: number; date?: DateKey }): Promise<Transaction> {
  const existing = await db.transactions.where('occurrenceKey').equals(o.occurrenceKey).first();
  if (existing) {
    await db.planned.update(o.id, { status: 'confirmed', transactionId: existing.id, updatedAt: now() });
    return existing;
  }
  const t = await createTransaction(
    { type: r.type, amountMinor: overrides.amountMinor ?? o.amountMinor, currency: o.currency, title: r.title, categoryId: r.categoryId, date: overrides.date ?? o.dueDate, paymentMethod: r.paymentMethod },
    { id: stableId('tx', r.id, o.scheduledDate), recurringId: r.id, occurrenceKey: o.occurrenceKey },
  );
  await db.planned.update(o.id, { status: 'confirmed', transactionId: t.id, updatedAt: now() });
  return t;
}

export async function confirmPlanned(id: string, overrides: { amountMinor?: number; date?: DateKey } = {}): Promise<void> {
  await db.transaction('rw', db.recurring, db.planned, db.transactions, async () => {
    const o = await db.planned.get(id);
    if (!o || o.status !== 'planned') return;
    const r = await db.recurring.get(o.recurringId);
    if (!r) throw new Error('Vorlage nicht gefunden');
    await confirmInner(o, r, overrides);
  });
}

export async function skipPlanned(id: string): Promise<void> {
  await db.planned.update(id, { status: 'skipped', updatedAt: now() });
}

export async function unskipPlanned(id: string): Promise<void> {
  await db.planned.update(id, { status: 'planned', updatedAt: now() });
}

export async function reschedulePlanned(id: string, dueDate: DateKey, amountMinor?: number): Promise<void> {
  await db.planned.update(id, { dueDate, ...(amountMinor !== undefined ? { amountMinor: assertSafeMinor(amountMinor) } : {}), updatedAt: now() });
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export async function setBudget(month: MonthKey, categoryId: string | null, currency: string, amountMinor: number | null, warnAt = 80): Promise<void> {
  const id = budgetId(month, categoryId, currency);
  if (amountMinor === null) {
    await db.budgets.delete(id);
    return;
  }
  assertSafeMinor(amountMinor);
  await db.budgets.put({ id, month, categoryId, currency, amountMinor: Math.max(0, amountMinor), warnAt, updatedAt: now() } satisfies Budget);
}

/** Copies budgets from the previous month (explicit action or preference). Returns count copied. */
export async function carryBudgets(toMonth: MonthKey): Promise<number> {
  return db.transaction('rw', db.budgets, async () => {
    const existing = await db.budgets.where('month').equals(toMonth).count();
    if (existing > 0) return 0;
    const prev = await db.budgets.where('month').equals(addMonthKey(toMonth, -1)).toArray();
    await db.budgets.bulkPut(prev.map((b) => ({ ...b, id: budgetId(toMonth, b.categoryId, b.currency), month: toMonth, updatedAt: now() })));
    return prev.length;
  });
}
