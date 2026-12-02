import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { withDefaults } from '../db/services/settings';
import type { AppSettings } from '../db/types';
import { todayKey, wallTimeOfInstant, deviceTimeZone, type DateKey } from '../domain/dates';
import { Loading } from '../ui/Basics';
import { setHapticsEnabled } from './haptics';

interface AppCtx {
  settings: AppSettings;
  today: DateKey;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('AppProvider missing');
  return c;
}
export const useSettings = () => useApp().settings;
export const useToday = () => useApp().today;

/** Current local date; re-evaluated every 30 s and when the tab becomes visible (handles midnight and time-zone changes). */
function useTodayKey(): DateKey {
  const [today, setToday] = useState(() => todayKey());
  useEffect(() => {
    const tick = () => setToday((prev) => {
      const next = todayKey();
      return next === prev ? prev : next;
    });
    const id = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, []);
  return today;
}

export function useNow(intervalMs = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    const vis = () => setNow(Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [intervalMs, enabled]);
  return now;
}

export function nowWallTime(): string {
  return wallTimeOfInstant(Date.now(), deviceTimeZone()).time;
}

function applyTheme(s: AppSettings) {
  const root = document.documentElement;
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const resolve = () => {
    const dark = s.theme === 'dark' || (s.theme === 'system' && !!mq?.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', dark ? '#111318' : '#F7F8FA');
  };
  resolve();
  root.dataset.accent = s.accent;
  root.dataset.density = s.density;
  root.classList.toggle('privacy', s.privacyMode);
  root.lang = 'de';
  if (s.theme === 'system' && mq) {
    mq.addEventListener('change', resolve);
    return () => mq.removeEventListener('change', resolve);
  }
  return undefined;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const raw = useLiveQuery(() => db.settings.get('app').then((s) => s ?? null), []);
  const today = useTodayKey();
  const settings = raw === undefined ? undefined : withDefaults(raw ?? undefined);
  useEffect(() => (settings ? applyTheme(settings) : undefined), [settings?.theme, settings?.accent, settings?.density, settings?.privacyMode]); // eslint-disable-line react-hooks/exhaustive-deps
  if (settings) setHapticsEnabled(settings.haptics);
  if (!settings) return <Loading />;
  return <Ctx.Provider value={{ settings, today }}>{children}</Ctx.Provider>;
}
