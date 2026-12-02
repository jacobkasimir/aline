import { addDays, isDateKey, isoWeekday, makeDateKey, type DateKey } from './dates';

/**
 * Detects a small set of unambiguous German date phrases in quick-capture text.
 * Never guesses: ambiguous input yields no match. The UI shows the result as a
 * preview the user can reject before saving.
 */
const WEEKDAYS: Record<string, number> = { montag: 0, dienstag: 1, mittwoch: 2, donnerstag: 3, freitag: 4, samstag: 5, sonntag: 6 };

export interface DateMatch {
  date: DateKey;
  matched: string;
  rest: string;
}

export function parseGermanDate(text: string, today: DateKey): DateMatch | null {
  const lower = text.toLowerCase();
  const tryMatch = (re: RegExp, fn: (m: RegExpExecArray) => DateKey | null): DateMatch | null => {
    // Use the last occurrence: the date phrase usually trails the title
    // ("Heute erledigen heute" → title "Heute erledigen", due today).
    let m: RegExpExecArray | null = null;
    for (const x of lower.matchAll(new RegExp(re.source, 'g'))) m = x as RegExpExecArray;
    if (!m) return null;
    const date = fn(m);
    if (!date) return null;
    const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').trim();
    return { date, matched: text.slice(m.index, m.index + m[0].length).trim(), rest };
  };
  return (
    tryMatch(/(?:^|\s)übermorgen(?=\s|$)/, () => addDays(today, 2)) ??
    tryMatch(/(?:^|\s)morgen(?=\s|$)/, () => addDays(today, 1)) ??
    tryMatch(/(?:^|\s)heute(?=\s|$)/, () => today) ??
    tryMatch(/(?:^|\s)in (\d{1,3}) tag(?:en)?(?=\s|$)/, (m) => addDays(today, Number(m[1]))) ??
    tryMatch(/(?:^|\s)in (\d{1,2}) woche(?:n)?(?=\s|$)/, (m) => addDays(today, Number(m[1]) * 7)) ??
    tryMatch(/(?:^|\s)(?:am |nächsten |kommenden )?(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)(?=\s|$)/, (m) => {
      const target = WEEKDAYS[m[1]!]!;
      const diff = (target - isoWeekday(today) + 7) % 7 || 7; // always the next one, never today
      return addDays(today, diff);
    }) ??
    tryMatch(/(?:^|\s)(?:am )?(\d{1,2})\.(\d{1,2})\.(\d{4})?(?=\s|$)/, (m) => {
      const d = Number(m[1]);
      const mo = Number(m[2]);
      let y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
      let key = makeDateKey(y, mo, d);
      if (!isDateKey(key)) return null;
      if (!m[3] && key < today) {
        y += 1;
        key = makeDateKey(y, mo, d);
        if (!isDateKey(key)) return null;
      }
      return key;
    })
  );
}
