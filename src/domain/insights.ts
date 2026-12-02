/**
 * Deterministic, explainable local insights. Every suggestion carries the
 * reason it appears. No external services, no guessing about causes.
 */
import type { AppSettings, Budget, Habit, HabitLog, Note, PlannedOccurrence, RecurringTransaction, Task, TaskProject, Transaction } from '../db/types';
import { addDays, diffDays, monthKey, type DateKey } from './dates';
import { evaluatePeriods, indexLogs, numericValue, primaryMetric } from './habits';
import { budgetUsage, totalsByCurrency } from './finance';
import { isOverdue } from './tasks';

export interface Suggestion {
  id: string;
  kind: 'overdue' | 'payments' | 'backup' | 'stale-project' | 'confirm-payments' | 'cancel-subscription';
  title: string;
  reason: string;
  action?: { label: string; path: string };
}

export interface SuggestionInput {
  today: DateKey;
  nowMs: number;
  tasks: Task[];
  projects: TaskProject[];
  planned: PlannedOccurrence[];
  recurring: RecurringTransaction[];
  settings: AppSettings;
  hasData: boolean;
}

export function computeSuggestions(i: SuggestionInput): Suggestion[] {
  const out: Suggestion[] = [];
  for (const t of i.tasks) {
    if (!isOverdue(t, i.today) || !t.dueDate) continue;
    const days = diffDays(i.today, t.dueDate);
    if (days >= 14) {
      out.push({
        id: `overdue:${t.id}`,
        kind: 'overdue',
        title: `„${t.title}“ ist seit ${days} Tagen überfällig.`,
        reason: `Fällig war die Aufgabe am ${t.dueDate}. Vielleicht neu planen oder bewusst streichen?`,
        action: { label: 'Aufgabe öffnen', path: `/tasks?task=${t.id}` },
      });
    }
  }
  const in7 = addDays(i.today, 7);
  const upcoming = i.planned.filter((p) => p.status === 'planned' && p.dueDate >= i.today && p.dueDate <= in7);
  if (upcoming.length >= 2) {
    out.push({ id: `payments:${i.today}`, kind: 'payments', title: `${upcoming.length} wiederkehrende Zahlungen sind in den nächsten 7 Tagen fällig.`, reason: 'Abgeleitet aus deinen wiederkehrenden Buchungen.', action: { label: 'Geplante Zahlungen', path: '/finance/recurring' } });
  }
  const awaiting = i.planned.filter((p) => p.status === 'planned' && p.dueDate < i.today);
  if (awaiting.length) {
    out.push({ id: `confirm:${i.today}`, kind: 'confirm-payments', title: `${awaiting.length} geplante Zahlung${awaiting.length === 1 ? '' : 'en'} warten auf Bestätigung.`, reason: 'Das Fälligkeitsdatum ist vorbei, aber es wurde noch keine Buchung bestätigt.', action: { label: 'Prüfen', path: '/finance/recurring' } });
  }
  if (i.hasData && i.settings.backupReminderDays > 0) {
    const last = i.settings.lastBackupAt;
    const days = last ? Math.floor((i.nowMs - last) / 86_400_000) : null;
    if (days === null || days >= i.settings.backupReminderDays) {
      out.push({
        id: `backup:${i.today}`,
        kind: 'backup',
        title: days === null ? 'Du hast noch keine Sicherung exportiert.' : `Deine letzte Sicherung ist ${days} Tage her.`,
        reason: `Deine Daten liegen nur in diesem Browser. Erinnerung alle ${i.settings.backupReminderDays} Tage (einstellbar).`,
        action: { label: 'Sicherung exportieren', path: '/settings/backup' },
      });
    }
  }
  for (const p of i.projects) {
    if (p.archived) continue;
    const open = i.tasks.filter((t) => t.projectId === p.id && t.status === 'open');
    if (!open.length) continue;
    const lastActivity = Math.max(p.updatedAt, ...i.tasks.filter((t) => t.projectId === p.id).map((t) => t.updatedAt));
    const days = Math.floor((i.nowMs - lastActivity) / 86_400_000);
    if (days >= 21) {
      out.push({ id: `stale:${p.id}:${Math.floor(days / 21)}`, kind: 'stale-project', title: `„${p.name}“ hat offene Aufgaben, aber seit ${days} Tagen keine Aktivität.`, reason: `${open.length} offene Aufgabe${open.length === 1 ? '' : 'n'}. Noch aktuell?`, action: { label: 'Projekt ansehen', path: `/tasks?view=project:${p.id}` } });
    }
  }
  for (const r of i.recurring) {
    if (!r.active || !r.isSubscription || !r.cancelReminderDays) continue;
    const next = i.planned.filter((p) => p.recurringId === r.id && p.status === 'planned' && p.dueDate >= i.today).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
    if (next && diffDays(next.dueDate, i.today) <= r.cancelReminderDays) {
      out.push({ id: `cancel:${r.id}:${next.dueDate}`, kind: 'cancel-subscription', title: `„${r.title}“ verlängert sich am ${next.dueDate}.`, reason: `Du wolltest ${r.cancelReminderDays} Tage vorher an eine mögliche Kündigung erinnert werden.`, action: { label: 'Abos ansehen', path: '/finance/recurring' } });
    }
  }
  return out.filter((s) => !i.settings.dismissedSuggestions[s.id]);
}

// ---------------------------------------------------------------------------
// Weekly review
// ---------------------------------------------------------------------------

export interface WeeklyReview {
  start: DateKey;
  end: DateKey;
  tasksCompleted: number;
  tasksCompletedPrev: number;
  tasksOverdue: number;
  habits: { id: string; name: string; done: number; eligible: number; skipped: number }[];
  habitConsistency: number | null;
  metricChanges: { habit: string; metric: string; unit: string; thisWeek: number; prevWeek: number }[];
  expenses: { currency: string; thisWeek: number; prevWeek: number }[];
  budgets: { label: string; percent: number | null; status: string }[];
  notesCreated: number;
  notesUpdated: number;
}

export interface ReviewInput {
  start: DateKey; // week start
  today: DateKey;
  weekStart: number;
  tasks: Task[];
  habits: Habit[];
  logs: HabitLog[];
  transactions: Transaction[];
  budgets: Budget[];
  notes: Note[];
  categoryName: (id: string | null) => string;
  /** Local-midnight epoch of a calendar date (device zone). */
  dayStartMs: (d: DateKey) => number;
}

export function weeklyReview(i: ReviewInput): WeeklyReview {
  const end = addDays(i.start, 6);
  const prevStart = addDays(i.start, -7);
  const from = i.dayStartMs(i.start);
  const to = i.dayStartMs(addDays(end, 1));
  const prevFrom = i.dayStartMs(prevStart);
  const inRange = (ms: number | undefined, a: number, b: number) => ms !== undefined && ms >= a && ms < b;

  const tasksCompleted = i.tasks.filter((t) => t.status === 'done' && inRange(t.completedAt, from, to)).length;
  const tasksCompletedPrev = i.tasks.filter((t) => t.status === 'done' && inRange(t.completedAt, prevFrom, from)).length;
  const tasksOverdue = i.tasks.filter((t) => isOverdue(t, i.today)).length;

  const idx = indexLogs(i.logs);
  const cutoff = end < i.today ? addDays(end, 1) : i.today; // evaluate as of end of week (or today)
  const habits = i.habits
    .filter((h) => !h.archived)
    .map((h) => {
      const periods = evaluatePeriods(h, idx, cutoff, i.weekStart, i.start).filter((p) => p.start >= i.start && p.end <= end);
      const done = periods.filter((p) => p.state === 'done').length;
      const skipped = periods.filter((p) => p.state === 'skipped').length;
      const eligible = periods.filter((p) => p.state === 'done' || p.state === 'missed' || p.state === 'failed').length;
      return { id: h.id, name: h.name, done, eligible, skipped };
    })
    .filter((h) => h.eligible > 0 || h.skipped > 0);
  const totDone = habits.reduce((s, h) => s + h.done, 0);
  const totEl = habits.reduce((s, h) => s + h.eligible, 0);

  const metricChanges: WeeklyReview['metricChanges'] = [];
  for (const h of i.habits) {
    const m = primaryMetric(h);
    if (!m || m.kind === 'text') continue;
    let a = 0;
    let b = 0;
    let hasA = false;
    let hasB = false;
    for (const l of i.logs) {
      if (l.habitId !== h.id || l.kind !== 'day') continue;
      const v = numericValue(l, m.id);
      if (l.date >= i.start && l.date <= end) {
        a += v;
        hasA ||= v > 0;
      } else if (l.date >= prevStart && l.date < i.start) {
        b += v;
        hasB ||= v > 0;
      }
    }
    if (hasA && hasB) metricChanges.push({ habit: h.name, metric: m.name, unit: m.kind === 'duration' ? 'min' : (m.unit ?? ''), thisWeek: m.kind === 'duration' ? Math.round(a / 60) : a, prevWeek: m.kind === 'duration' ? Math.round(b / 60) : b });
  }

  const thisTx = i.transactions.filter((t) => t.date >= i.start && t.date <= end);
  const prevTx = i.transactions.filter((t) => t.date >= prevStart && t.date < i.start);
  const cur = totalsByCurrency(thisTx);
  const prev = totalsByCurrency(prevTx);
  const currencies = [...new Set([...cur, ...prev].map((c) => c.currency))];
  const expenses = currencies.map((c) => ({ currency: c, thisWeek: cur.find((x) => x.currency === c)?.expense ?? 0, prevWeek: prev.find((x) => x.currency === c)?.expense ?? 0 }));

  const mk = monthKey(end <= i.today ? end : i.today);
  const budgets = budgetUsage(i.budgets, i.transactions, mk).map((u) => ({ label: u.budget.categoryId ? i.categoryName(u.budget.categoryId) : 'Gesamtbudget', percent: u.percent, status: u.status }));

  const notesCreated = i.notes.filter((n) => inRange(n.createdAt, from, to)).length;
  const notesUpdated = i.notes.filter((n) => inRange(n.updatedAt, from, to) && !inRange(n.createdAt, from, to)).length;

  return { start: i.start, end, tasksCompleted, tasksCompletedPrev, tasksOverdue, habits, habitConsistency: totEl > 0 ? totDone / totEl : null, metricChanges, expenses, budgets, notesCreated, notesUpdated };
}

