import { BarChart3, Bell, CalendarCheck2, CheckSquare, Home, MoreHorizontal, NotebookText, Settings, Wallet, type LucideIcon } from 'lucide-react';
import type { NavSection } from '../db/types';
import { t } from '../i18n/de';

export const NAV: Record<NavSection, { path: string; label: string; icon: LucideIcon }> = {
  today: { path: '/', label: t.nav.today, icon: Home },
  tasks: { path: '/tasks', label: t.nav.tasks, icon: CheckSquare },
  habits: { path: '/habits', label: t.nav.habits, icon: CalendarCheck2 },
  finance: { path: '/finance', label: t.nav.finance, icon: Wallet },
  notes: { path: '/notes', label: t.nav.notes, icon: NotebookText },
  insights: { path: '/insights', label: t.nav.insights, icon: BarChart3 },
  settings: { path: '/settings', label: t.nav.settings, icon: Settings },
};
export const NAV_ORDER: NavSection[] = ['today', 'tasks', 'habits', 'notes', 'finance', 'insights'];
export const MoreIcon = MoreHorizontal;
export const RemindersIcon = Bell;

export function isActivePath(pathname: string, path: string): boolean {
  return path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(path + '/');
}
