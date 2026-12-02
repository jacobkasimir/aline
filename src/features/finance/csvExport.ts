import type { FinanceCategory, Transaction } from '../../db/types';
import { toCsv } from '../../domain/csv';
import { minorToDecimalString } from '../../domain/money';

/**
 * Finance CSV export. Columns (documented in README):
 * date (ISO 8601 YYYY-MM-DD), type (income|expense), title, category, amount
 * (positive decimal, no grouping), currency (ISO 4217), payment_method, notes,
 * recurring (yes|no), id.
 */
export const CSV_COLUMNS = ['date', 'type', 'title', 'category', 'amount', 'currency', 'payment_method', 'notes', 'recurring', 'id'];

export function transactionsCsv(txs: Transaction[], categories: FinanceCategory[], opts: { german: boolean }): string {
  const cat = new Map(categories.map((c) => [c.id, c.name]));
  const sep = opts.german ? ';' : ',';
  const dec = opts.german ? ',' : '.';
  const rows = [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((t) => [
    t.date,
    t.type,
    t.title,
    t.categoryId ? cat.get(t.categoryId) ?? '' : '',
    minorToDecimalString(t.amountMinor, t.currency, dec),
    t.currency,
    t.paymentMethod ?? '',
    t.notes ?? '',
    t.recurringId ? 'yes' : 'no',
    t.id,
  ]);
  // User-provided text columns get formula-injection protection: title, category, payment_method, notes.
  return '﻿' + toCsv(CSV_COLUMNS, rows, sep, new Set([2, 3, 6, 7]));
}
