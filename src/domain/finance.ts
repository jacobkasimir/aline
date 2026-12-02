import type { Budget, PlannedOccurrence, RecurringTransaction, Transaction, TxType } from '../db/types';
import { monthKey, type DateKey, type MonthKey } from './dates';
import { occurrencesPerYear } from './recurrence';
import { percentUsed, scaleMinor } from './money';

export interface PeriodTotals {
  currency: string;
  income: number;
  expense: number;
  net: number;
}

/** Totals per currency. Never sums different currencies together. */
export function totalsByCurrency(txs: Transaction[]): PeriodTotals[] {
  const map = new Map<string, PeriodTotals>();
  for (const t of txs) {
    let e = map.get(t.currency);
    if (!e) map.set(t.currency, (e = { currency: t.currency, income: 0, expense: 0, net: 0 }));
    if (t.type === 'income') e.income += t.amountMinor;
    else e.expense += t.amountMinor;
    e.net = e.income - e.expense;
    if (!Number.isSafeInteger(e.income) || !Number.isSafeInteger(e.expense)) throw new RangeError('Summe außerhalb des sicheren Bereichs');
  }
  return [...map.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export function filterByPeriod(txs: Transaction[], from: DateKey, to: DateKey): Transaction[] {
  return txs.filter((t) => t.date >= from && t.date <= to);
}

export function spendingByCategory(txs: Transaction[], currency: string, type: TxType = 'expense'): { categoryId: string | null; amountMinor: number }[] {
  const map = new Map<string | null, number>();
  for (const t of txs) if (t.type === type && t.currency === currency) map.set(t.categoryId, (map.get(t.categoryId) ?? 0) + t.amountMinor);
  return [...map.entries()].map(([categoryId, amountMinor]) => ({ categoryId, amountMinor })).sort((a, b) => b.amountMinor - a.amountMinor);
}

export interface BudgetUsage {
  budget: Budget;
  spentMinor: number;
  remainingMinor: number;
  /** null when the budget is zero (no division). */
  percent: number | null;
  status: 'ok' | 'warn' | 'over';
}

/**
 * Budget usage computed directly from transactions. The overall budget uses
 * all expenses in its currency — never a sum of category budgets.
 */
export function budgetUsage(budgets: Budget[], txs: Transaction[], month: MonthKey): BudgetUsage[] {
  const monthTx = txs.filter((t) => t.type === 'expense' && monthKey(t.date) === month);
  return budgets
    .filter((b) => b.month === month)
    .map((b) => {
      const spent = monthTx.filter((t) => t.currency === b.currency && (b.categoryId === null || t.categoryId === b.categoryId)).reduce((s, t) => s + t.amountMinor, 0);
      const percent = percentUsed(spent, b.amountMinor);
      const over = b.amountMinor <= 0 ? spent > 0 : spent > b.amountMinor;
      const status: BudgetUsage['status'] = over ? 'over' : percent !== null && percent >= b.warnAt ? 'warn' : 'ok';
      return { budget: b, spentMinor: spent, remainingMinor: b.amountMinor - spent, percent, status };
    });
}

export function budgetId(month: MonthKey, categoryId: string | null, currency: string): string {
  return `${month}|${categoryId ?? 'overall'}|${currency}`;
}

/** Estimated monthly and yearly cost of a recurring template (estimate, not a forecast of actual charges). */
export function recurringEstimates(r: RecurringTransaction): { monthlyMinor: number; yearlyMinor: number; perYear: number } {
  const perYear = occurrencesPerYear(r.rule);
  // Use a rational approximation with 1/1000 precision to keep integer math.
  const k = Math.round(perYear * 1000);
  return { perYear, yearlyMinor: scaleMinor(r.amountMinor, k, 1000), monthlyMinor: scaleMinor(r.amountMinor, k, 12000) };
}

export function plannedInRange(occ: PlannedOccurrence[], from: DateKey, to: DateKey): PlannedOccurrence[] {
  return occ.filter((o) => o.status === 'planned' && o.dueDate >= from && o.dueDate <= to).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
}

export function monthlyTrend(txs: Transaction[], currency: string, months: MonthKey[]): { month: MonthKey; income: number; expense: number }[] {
  const map = new Map(months.map((m) => [m, { month: m, income: 0, expense: 0 }]));
  for (const t of txs) {
    if (t.currency !== currency) continue;
    const e = map.get(monthKey(t.date));
    if (!e) continue;
    if (t.type === 'income') e.income += t.amountMinor;
    else e.expense += t.amountMinor;
  }
  return months.map((m) => map.get(m)!);
}
