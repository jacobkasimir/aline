import { describe, expect, it } from 'vitest';
import { isStorageError, isStorageFull, saveErrorMessage, STORAGE_FULL_MESSAGE } from './saveErrors';

const err = (name: string, message = '', inner?: unknown) => Object.assign(new Error(message), { name, inner });

describe('saveErrors', () => {
  it('detects a quota error wrapped in a Dexie AbortError', () => {
    const e = err('AbortError', 'Transaction aborted', err('QuotaExceededError', 'The quota has been exceeded.'));
    expect(isStorageFull(e)).toBe(true);
    expect(saveErrorMessage(e)).toBe(STORAGE_FULL_MESSAGE);
  });
  it('detects a disk-full message without a quota name', () => {
    expect(isStorageFull(err('UnknownError', 'Disk full'))).toBe(true);
  });
  it('treats other abort errors as storage errors but not as full', () => {
    const e = err('AbortError', 'Transaction aborted');
    expect(isStorageFull(e)).toBe(false);
    expect(isStorageError(e)).toBe(true);
    expect(saveErrorMessage(e)).toContain('Lade Aline neu');
  });
  it('keeps validation messages', () => {
    expect(saveErrorMessage(new Error('Der Betrag muss größer als 0 sein.'))).toBe('Konnte nicht speichern: Der Betrag muss größer als 0 sein.');
    expect(isStorageError(new Error('x'))).toBe(false);
  });
});

import { freeBytes } from './StorageWarning';
describe('freeBytes', () => {
  it('returns free quota or null when unknown', () => {
    expect(freeBytes(10, 100)).toBe(90);
    expect(freeBytes(200, 100)).toBe(0);
    expect(freeBytes(null, 100)).toBeNull();
    expect(freeBytes(1, 0)).toBeNull();
  });
});
