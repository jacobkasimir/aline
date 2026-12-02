import { describe, expect, it } from 'vitest';
import { formatMoney, minorToDecimalString, parseMoneyInput, percentUsed, sumByCurrency } from './money';

const p = (s: string, c = 'EUR', l = 'de-DE') => {
  const r = parseMoneyInput(s, c, l);
  return r.ok ? r.amountMinor : r.error;
};

describe('money parsing', () => {
  it('parses German formats exactly', () => {
    expect(p('12,34')).toBe(1234);
    expect(p('1.234,56')).toBe(123456);
    expect(p('1.234')).toBe(123400);
    expect(p('12.5')).toBe(1250); // not a valid group → decimal
    expect(p('0,1')).toBe(10);
    expect(p(',5')).toBe(50);
    expect(p('1 234,00 €')).toBe(123400);
    expect(p('0,10')).toBe(10);
    expect(p('-3,50')).toBe(-350);
  });
  it('rejects invalid and over-precise input', () => {
    expect(p('')).toBe('empty');
    expect(p('1,2,3')).toBe('invalid');
    expect(p('1.23.4')).toBe('invalid');
    expect(p('1,234')).toBe('precision');
    expect(p('abc')).toBe('empty');
    expect(p('99999999999999999')).toBe('range');
  });
  it('parses English locale', () => {
    expect(p('1,234.56', 'USD', 'en-US')).toBe(123456);
  });
  it('respects currency decimals', () => {
    expect(p('1500', 'JPY')).toBe(1500);
    expect(p('15,5', 'JPY')).toBe('precision');
  });
  it('avoids float errors', () => {
    expect(p('0,1')! as number + (p('0,2') as number)).toBe(30);
    expect(minorToDecimalString(30, 'EUR')).toBe('0.30');
    expect(minorToDecimalString(-5, 'EUR')).toBe('-0.05');
  });
  it('formats with Intl', () => {
    expect(formatMoney(123456, 'EUR', 'de-DE').replace(/\s/g, ' ')).toBe('1.234,56 €');
  });
  it('never mixes currencies', () => {
    const s = sumByCurrency([{ amountMinor: 100, currency: 'EUR' }, { amountMinor: 50, currency: 'USD' }, { amountMinor: 1, currency: 'EUR' }]);
    expect(s.get('EUR')).toBe(101);
    expect(s.get('USD')).toBe(50);
  });
  it('handles zero budgets', () => {
    expect(percentUsed(100, 0)).toBeNull();
    expect(percentUsed(50, 200)).toBe(25);
  });
});
