import { db, now } from '../db';
import type { AppSettings, DayEntry } from '../types';
import type { DateKey } from '../../domain/dates';

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'app',
  displayName: '',
  locale: 'de-DE',
  language: 'de',
  currency: 'EUR',
  weekStart: 0,
  theme: 'system',
  accent: 'indigo',
  density: 'comfortable',
  timeFormat: '24h',
  dashboardWidgets: [
    { id: 'focus', visible: true },
    { id: 'reminders', visible: true },
    { id: 'habits', visible: true },
    { id: 'upcoming', visible: true },
    { id: 'finance', visible: true },
    { id: 'suggestions', visible: true },
  ],
  mobileNav: ['today', 'tasks', 'habits', 'notes'],
  notificationsEnabled: false,
  backupReminderDays: 14,
  lastBackupAt: null,
  onboardingDone: false,
  privacyMode: false,
  budgetAutoCarry: false,
  demoData: false,
  dismissedSuggestions: {},
  habitOneTapCheck: true,
  haptics: true,
  updatedAt: 0,
};

const OLD_MOBILE_NAV = ['today', 'tasks', 'habits', 'finance'];

/** Merges stored settings with defaults so new settings get sane values after upgrades. */
export function withDefaults(s: Partial<AppSettings> | undefined): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(s ?? {}), id: 'app' as const };
  const known = new Set(DEFAULT_SETTINGS.dashboardWidgets.map((w) => w.id));
  const widgets = merged.dashboardWidgets.filter((w) => known.has(w.id));
  for (const w of DEFAULT_SETTINGS.dashboardWidgets) if (!widgets.some((x) => x.id === w.id)) widgets.push(w);
  merged.dashboardWidgets = widgets;
  const nav = merged.mobileNav;
  if (!nav.includes('notes') && nav.length === OLD_MOBILE_NAV.length && OLD_MOBILE_NAV.every((k, i) => nav[i] === k)) {
    merged.mobileNav = [...DEFAULT_SETTINGS.mobileNav];
  }
  return merged;
}

export async function getSettings(): Promise<AppSettings> {
  return withDefaults(await db.settings.get('app'));
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const cur = await getSettings();
    await db.settings.put({ ...cur, ...patch, id: 'app', updatedAt: now() });
  });
}

export async function getDay(date: DateKey): Promise<DayEntry> {
  return (await db.days.get(date)) ?? { date, intention: '', focusTaskIds: [], updatedAt: 0 };
}

export async function updateDay(date: DateKey, patch: Partial<Omit<DayEntry, 'date'>>): Promise<void> {
  await db.transaction('rw', db.days, async () => {
    const cur = await getDay(date);
    await db.days.put({ ...cur, ...patch, date, updatedAt: now() });
  });
}

export const MAX_FOCUS = 3;

export async function setFocus(date: DateKey, ids: string[]): Promise<void> {
  await updateDay(date, { focusTaskIds: [...new Set(ids)].slice(0, MAX_FOCUS) });
}
