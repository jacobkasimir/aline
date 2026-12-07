import { z } from 'zod';
import { createOp } from '../ops.ts';
import { newTransaction, toMinor } from '../records.ts';
import { ToolError } from '../store.ts';
import { need, opId, str } from './common.ts';
import { defineTool } from './types.ts';

/** Same rule as isValidCurrency in src/domain/money.ts (src/ can not be imported from Deno). */
function validCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: code });
    return true;
  } catch {
    return false;
  }
}

export const financeTools = [
  defineTool({
    name: 'create_transaction',
    title: 'Create transaction',
    description:
      'Books ONE new income or expense for the user. `amount` is a positive number in major units (19.99 means 19.99), the sign comes from `type`. ' +
      'Currency defaults to the user\'s currency (see get_overview). categoryId is optional; it must be a finance category of the same kind as `type` (ids and names are in get_overview). date is YYYY-MM-DD. ' +
      'Claude can not read, change or delete transactions, budgets or recurring bookings: this is create-only, so a wrong booking can only be fixed by the user in the app. Do not retry after an error without checking with the user. Returns the id.',
    input: {
      type: z.enum(['income', 'expense']),
      amount: z.number().positive(),
      currency: z.string().optional(),
      title: z.string().min(1),
      categoryId: z.string().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD'),
      paymentMethod: z.string().optional(),
      notes: z.string().optional(),
    },
    async run(a, store) {
      const settings = await store.get('settings', 'app');
      const currency = (a.currency?.trim().toUpperCase() || str(settings?.data.currency) || 'EUR');
      if (!validCurrency(currency)) throw new ToolError(`invalid currency: ${a.currency ?? currency}`);
      let amountMinor: number;
      try {
        amountMinor = toMinor(a.amount, currency);
      } catch {
        throw new ToolError('invalid amount: must be greater than 0 and within a safe range');
      }
      if (!a.title.trim()) throw new ToolError('title must not be empty');
      if (a.categoryId) {
        const c = await need(store, 'categories', a.categoryId, 'category');
        if (c.data.kind !== a.type) throw new ToolError(`category "${str(c.data.name)}" is an ${str(c.data.kind)} category, not ${a.type}`);
        if (c.data.archived === true) throw new ToolError(`category "${str(c.data.name)}" is archived`);
      }
      const now = store.now();
      const id = store.newId();
      const record = newTransaction(
        { type: a.type, amountMinor, currency, title: a.title, categoryId: a.categoryId ?? null, date: a.date, paymentMethod: a.paymentMethod, notes: a.notes },
        { id, now },
      );
      await store.createTransaction(createOp('transactions', id, record, opId(store), now));
      return { id, amountMinor, currency };
    },
  }),
];
