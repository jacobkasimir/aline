/**
 * Money is stored as integer minor units (e.g. cents) together with an ISO 4217
 * currency code. No floating-point arithmetic is used for monetary values.
 */

export interface Money {
  amountMinor: number;
  currency: string;
}

export const SUPPORTED_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK'] as const;

const fractionCache = new Map<string, number>();
export function currencyFractionDigits(currency: string): number {
  let v = fractionCache.get(currency);
  if (v === undefined) {
    try {
      v = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      v = 2;
    }
    fractionCache.set(currency, v);
  }
  return v;
}

export function isValidCurrency(code: unknown): code is string {
  if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code)) return false;
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: code });
    return true;
  } catch {
    return false;
  }
}

export function assertSafeMinor(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RangeError('Betrag außerhalb des sicheren Bereichs');
  return n;
}

export type ParseResult = { ok: true; amountMinor: number } | { ok: false; error: 'empty' | 'invalid' | 'precision' | 'range' };

/**
 * Parses a user-entered decimal string to minor units without floating point.
 *
 * Locale rules (de-DE and similar): "," is the decimal separator; "." groups
 * thousands and is only accepted in groups of exactly three digits
 * ("1.234,56"). A single "." followed by anything other than three digits is
 * read as a decimal point ("12.5" → 12,50) because it cannot be a valid group.
 * "1.234" is therefore 1234. For en-* locales the roles are swapped.
 */
export function parseMoneyInput(input: string, currency: string, locale = 'de-DE'): ParseResult {
  let s = input.trim().replace(/[\s\u00a0\u202f']/g, '').replace(/^[^\d,.\-+]+|[^\d,.]+$/g, '');
  if (!s) return { ok: false, error: 'empty' };
  let negative = false;
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) s = s.slice(1);
  const commaDecimal = !locale.toLowerCase().startsWith('en');
  const dec = commaDecimal ? ',' : '.';
  const grp = commaDecimal ? '.' : ',';
  if (!/^[\d.,]+$/.test(s)) return { ok: false, error: 'invalid' };

  let intPart: string;
  let fracPart = '';
  const decCount = s.split(dec).length - 1;
  if (decCount > 1) return { ok: false, error: 'invalid' };
  if (decCount === 1) {
    [intPart, fracPart] = s.split(dec) as [string, string];
    if (fracPart.includes(grp)) return { ok: false, error: 'invalid' };
    if (intPart.includes(grp) && !new RegExp(`^\\d{1,3}(\\${grp}\\d{3})+$`).test(intPart)) return { ok: false, error: 'invalid' };
    intPart = intPart.replaceAll(grp, '');
  } else if (s.includes(grp)) {
    if (new RegExp(`^\\d{1,3}(\\${grp}\\d{3})+$`).test(s)) {
      intPart = s.replaceAll(grp, '');
    } else if ((s.split(grp).length - 1) === 1) {
      // Not a valid grouping → the separator must be meant as a decimal point.
      [intPart, fracPart] = s.split(grp) as [string, string];
    } else {
      return { ok: false, error: 'invalid' };
    }
  } else {
    intPart = s;
  }
  if (intPart === '') intPart = '0';
  if (!/^\d+$/.test(intPart) || (fracPart && !/^\d+$/.test(fracPart))) return { ok: false, error: 'invalid' };
  const digits = currencyFractionDigits(currency);
  if (fracPart.length > digits) {
    // Allow trailing zeros beyond precision ("1,500" for JPY is not allowed, "1,50" for EUR is).
    if (/^0+$/.test(fracPart.slice(digits))) fracPart = fracPart.slice(0, digits);
    else return { ok: false, error: 'precision' };
  }
  const minorStr = intPart.replace(/^0+(?=\d)/, '') + fracPart.padEnd(digits, '0');
  if (minorStr.length > 15) return { ok: false, error: 'range' };
  const n = Number(minorStr);
  if (!Number.isSafeInteger(n)) return { ok: false, error: 'range' };
  return { ok: true, amountMinor: negative ? -n : n };
}

/** Converts minor units to a plain decimal string ("1234.5" → "1234.50"), exact. */
export function minorToDecimalString(amountMinor: number, currency: string, decimalSep = '.'): string {
  const digits = currencyFractionDigits(currency);
  const neg = amountMinor < 0;
  const abs = String(Math.abs(amountMinor)).padStart(digits + 1, '0');
  const int = digits ? abs.slice(0, -digits) : abs;
  const frac = digits ? abs.slice(-digits) : '';
  return `${neg ? '-' : ''}${int}${frac ? decimalSep + frac : ''}`;
}

/** Value for editing inputs, using the locale's decimal separator without grouping. */
export function minorToInputString(amountMinor: number, currency: string, locale = 'de-DE'): string {
  return minorToDecimalString(amountMinor, currency, locale.toLowerCase().startsWith('en') ? '.' : ',');
}

const nfCache = new Map<string, Intl.NumberFormat>();
export function formatMoney(amountMinor: number, currency: string, locale = 'de-DE', opts: { signDisplay?: 'auto' | 'always' | 'exceptZero' } = {}): string {
  const key = `${locale}|${currency}|${opts.signDisplay ?? 'auto'}`;
  let nf = nfCache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(locale, { style: 'currency', currency, signDisplay: opts.signDisplay ?? 'auto' });
    nfCache.set(key, nf);
  }
  // Format via the exact decimal string to avoid binary rounding for large values.
  const dec = minorToDecimalString(amountMinor, currency);
  return nf.format(dec as unknown as number);
}

/** Sums amounts grouped by currency; never mixes currencies. */
export function sumByCurrency(items: Iterable<Money>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const it of items) {
    const next = (totals.get(it.currency) ?? 0) + it.amountMinor;
    totals.set(it.currency, assertSafeMinor(next));
  }
  return totals;
}

/** Percentage used (integer arithmetic, rounded). Returns null for zero/negative budgets. */
export function percentUsed(spentMinor: number, budgetMinor: number): number | null {
  if (budgetMinor <= 0) return null;
  return Math.round((spentMinor * 100) / budgetMinor);
}

/** Multiply minor units by a rational factor with rounding half away from zero. */
export function scaleMinor(amountMinor: number, numerator: number, denominator: number): number {
  const v = (amountMinor * numerator) / denominator;
  return Math.sign(v) * Math.round(Math.abs(v));
}
