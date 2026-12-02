import { describe, expect, it } from 'vitest';
import { parseGermanDate } from './dateParse';

describe('quick capture date phrases', () => {
  const today = '2026-11-30'; // Monday
  it('detects simple phrases and strips them', () => {
    expect(parseGermanDate('Zahnarzt anrufen morgen', today)).toEqual({ date: '2026-12-01', matched: 'morgen', rest: 'Zahnarzt anrufen' });
    expect(parseGermanDate('übermorgen Müll', today)?.date).toBe('2026-12-02');
    expect(parseGermanDate('Bericht in 3 Tagen', today)?.date).toBe('2026-12-03');
  });
  it('weekday means the next one, not today', () => {
    expect(parseGermanDate('Montag Sport', today)?.date).toBe('2026-12-07');
    expect(parseGermanDate('am Freitag Party', today)?.date).toBe('2026-12-04');
  });
  it('explicit dates roll to next year if past', () => {
    expect(parseGermanDate('Steuer 31.5.', today)?.date).toBe('2027-05-31');
    expect(parseGermanDate('Termin 24.12.2026', today)?.date).toBe('2026-12-24');
    expect(parseGermanDate('Termin 31.2.', today)).toBeNull();
  });
  it('does not match inside words', () => {
    expect(parseGermanDate('Morgenroutine planen', today)).toBeNull();
    expect(parseGermanDate('Heutelied', today)).toBeNull();
  });
  it('takes the last occurrence when a phrase repeats', () => {
    expect(parseGermanDate('Heute erledigen heute', today)).toEqual({ date: today, matched: 'heute', rest: 'Heute erledigen' });
    expect(parseGermanDate('Morgen-Meeting vorbereiten morgen', today)?.rest).toBe('Morgen-Meeting vorbereiten');
  });
});
