import { describe, expect, it } from 'vitest';
import type { Budget, RecurringTransaction, Transaction } from '../db/types';
import { budgetUsage, filterByPeriod, recurringEstimates, totalsByCurrency } from './finance';
import { isOverdue } from './tasks';

const tx = (p: Partial<Transaction>): Transaction => ({ id: Math.random().toString(), type: 'expense', amountMinor: 0, currency: 'EUR', title: '', categoryId: null, date: '2026-11-10', createdAt: 0, updatedAt: 0, ...p });

describe('finance', () => {
  const txs = [tx({ type: 'income', amountMinor: 300000 }), tx({ amountMinor: 1999, categoryId: 'food' }), tx({ amountMinor: 1, categoryId: 'food' }), tx({ amountMinor: 5000, currency: 'USD' }), tx({ amountMinor: 700, date: '2026-10-31' })];
  it('totals separate income/expense and currencies', () => {
    const t = totalsByCurrency(filterByPeriod(txs, '2026-11-01', '2026-11-30'));
    expect(t).toEqual([
      { currency: 'EUR', income: 300000, expense: 2000, net: 298000 },
      { currency: 'USD', income: 0, expense: 5000, net: -5000 },
    ]);
  });
  it('budget usage from transactions incl. zero budgets', () => {
    const budgets: Budget[] = [
      { id: '1', month: '2026-11', categoryId: null, amountMinor: 10000, currency: 'EUR', warnAt: 80, updatedAt: 0 },
      { id: '2', month: '2026-11', categoryId: 'food', amountMinor: 0, currency: 'EUR', warnAt: 80, updatedAt: 0 },
    ];
    const u = budgetUsage(budgets, txs, '2026-11');
    expect(u[0]).toMatchObject({ spentMinor: 2000, remainingMinor: 8000, percent: 20, status: 'ok' });
    expect(u[1]).toMatchObject({ spentMinor: 2000, percent: null, status: 'over' });
  });
  it('subscription estimates', () => {
    const r = { amountMinor: 1299, rule: { freq: 'monthly', interval: 1 } } as RecurringTransaction;
    expect(recurringEstimates(r)).toMatchObject({ monthlyMinor: 1299, yearlyMinor: 15588 });
    const y = { amountMinor: 12000, rule: { freq: 'yearly', interval: 1 } } as RecurringTransaction;
    expect(recurringEstimates(y).monthlyMinor).toBe(1000);
  });
});

describe('tasks', () => {
  it('date-only tasks are overdue only after their local date', () => {
    expect(isOverdue({ status: 'open', dueDate: '2026-11-30' }, '2026-11-30', '23:59')).toBe(false);
    expect(isOverdue({ status: 'open', dueDate: '2026-11-29' }, '2026-11-30')).toBe(true);
    expect(isOverdue({ status: 'open', dueDate: '2026-11-30', dueTime: '09:00' }, '2026-11-30', '10:00')).toBe(true);
    expect(isOverdue({ status: 'done', dueDate: '2026-11-01' }, '2026-11-30')).toBe(false);
  });
});
