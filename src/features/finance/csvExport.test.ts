import { describe, expect, it } from 'vitest';
import { transactionsCsv } from './csvExport';
import type { Transaction } from '../../db/types';

const tx = (p: Partial<Transaction>): Transaction => ({ id: 'id1', type: 'expense', amountMinor: 123456, currency: 'EUR', title: 'x', categoryId: null, date: '2026-11-10', createdAt: 0, updatedAt: 0, ...p });

describe('finance csv', () => {
  it('exports German-friendly format with protection', () => {
    const csv = transactionsCsv([tx({ title: '=cmd|"/c calc"!A1', notes: 'a;b' })], [], { german: true });
    const lines = csv.replace('﻿', '').split('\r\n');
    expect(lines[0]).toBe('date;type;title;category;amount;currency;payment_method;notes;recurring;id');
    expect(lines[1]).toBe(`2026-11-10;expense;"'=cmd|""/c calc""!A1";;1234,56;EUR;;"a;b";no;id1`);
  });
  it('exports international format', () => {
    const csv = transactionsCsv([tx({ amountMinor: 5, currency: 'JPY' })], [], { german: false });
    expect(csv.split('\r\n')[1]).toContain(',5,JPY,');
  });
});
