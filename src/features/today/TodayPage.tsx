import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, CalendarClock, Lightbulb, ListChecks, Plus, Settings2, Star, Wallet, X, Eye, EyeOff, Compass } from 'lucide-react';
import { db } from '../../db/db';
import { NONE } from '../../ui/empty';
import type { DashboardWidget, Task } from '../../db/types';
import { setFocus, updateDay, updateSettings } from '../../db/services/settings';
import { setTaskStatus, updateTask } from '../../db/services/tasks';
import { addDays, formatDateKey, formatRelativeDay, monthKey, startOfMonth, endOfMonth, wallTimeOfInstant } from '../../domain/dates';
import { isOverdue } from '../../domain/tasks';
import { isRelevantOn, logId, dayState } from '../../domain/habits';
import { budgetUsage, plannedInRange, totalsByCurrency } from '../../domain/finance';
import { formatMoney } from '../../domain/money';
import { computeSuggestions } from '../../domain/insights';
import { dueAt } from '../../domain/reminders';
import { useNow, useSettings, useToday, nowWallTime } from '../../app/context';
import { useShell } from '../../app/Shell';
import { Money, ProgressBar } from '../../ui/Basics';
import { Dialog } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { FocusPicker } from './FocusPicker';
import { PriorityLabel } from '../tasks/TaskRow';
import { HabitTracker } from '../habits/HabitTracker';
import { DayEditor } from '../habits/DayEditor';
import { groupedHabits } from '../habits/HabitsPage';
import { ReminderItem } from '../reminders/RemindersPage';
import { TaskEditor } from '../tasks/TaskEditor';
import { PlanningFlow } from './PlanningFlow';

function greeting(name: string): string {
  const h = new Date().getHours();
  const base = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend';
  return name ? `${base}, ${name}` : base;
}

export default function TodayPage() {
  const s = useSettings();
  const today = useToday();
  const now = useNow(30_000);
  const { openQuickAdd } = useShell();
  const toast = useToast();
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [editDay, setEditDay] = useState<{ habitId: string; date: string } | null>(null);

  const day = useLiveQuery(() => db.days.get(today), [today]);
  const tasks = useLiveQuery(() => db.tasks.where('status').equals('open').toArray(), []) ?? NONE;
  const focusTasks = useLiveQuery(async () => (day?.focusTaskIds.length ? (await db.tasks.bulkGet(day.focusTaskIds)) : []), [day?.focusTaskIds.join()]) ?? NONE;
  const habits = useLiveQuery(() => db.habits.toArray(), []) ?? NONE;
  const groups = useLiveQuery(() => db.habitGroups.toArray(), []) ?? NONE;
  const weekFrom = addDays(today, -7);
  const logs = useLiveQuery(() => db.habitLogs.where('date').between(weekFrom, today, true, true).toArray(), [weekFrom, today]) ?? NONE;
  const mk = monthKey(today);
  const monthTx = useLiveQuery(() => db.transactions.where('date').between(startOfMonth(today), endOfMonth(today), true, true).toArray(), [mk]) ?? NONE;
  const budgets = useLiveQuery(() => db.budgets.where('month').equals(mk).toArray(), [mk]) ?? NONE;
  const planned = useLiveQuery(() => db.planned.where('status').equals('planned').toArray(), []) ?? NONE;
  const recurring = useLiveQuery(() => db.recurring.toArray(), []) ?? NONE;
  const reminders = useLiveQuery(() => db.reminders.where('status').equals('active').toArray(), []) ?? NONE;
  const projects = useLiveQuery(() => db.projects.toArray(), []) ?? NONE;
  const hasData = useLiveQuery(async () => (await db.tasks.count()) + (await db.notes.count()) + (await db.habits.count()) + (await db.transactions.count()) > 0, []) ?? false;

  const [intention, setIntention] = useState<string | null>(null);
  const intentionValue = intention ?? day?.intention ?? '';

  const nowTime = nowWallTime();
  const dueHabits = habits.filter((h) => isRelevantOn(h, today));
  const logIdx = useMemo(() => new Map(logs.map((l) => [l.id, l])), [logs]);
  const habitsDone = dueHabits.filter((h) => dayState(h, today, logIdx.get(logId(h.id, 'day', today)), today) === 'done').length;
  const validFocus = focusTasks.filter((x): x is Task => !!x);
  const focusDone = validFocus.filter((x) => x.status === 'done').length;

  const dueReminders = reminders.filter((r) => dueAt(r) <= now).sort((a, b) => dueAt(a) - dueAt(b));
  const suggestions = computeSuggestions({ today, nowMs: now, tasks, projects, planned, recurring, settings: s, hasData });

  const widgets: Record<DashboardWidget, () => React.ReactNode> = {
    focus: () => (
      <section className="card" aria-labelledby="w-focus">
        <div className="card-head"><h2 id="w-focus" className="card-title-row"><Star size={16} /> {t.widget.focus}</h2><button className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}>Fokus wählen</button></div>
        {validFocus.length === 0 ? (
          <p className="small muted">Was ist heute wirklich wichtig? Wähle bis zu drei Aufgaben als Fokus.</p>
        ) : (
          <ol className="list">
            {validFocus.map((x, i) => {
              const overdue = isOverdue(x, today, nowTime);
              const move = (dir: -1 | 1) => {
                const ids = [...(day?.focusTaskIds ?? [])].filter((id) => validFocus.some((v) => v.id === id));
                const j = i + dir;
                if (j < 0 || j >= ids.length) return;
                [ids[i], ids[j]] = [ids[j]!, ids[i]!];
                void setFocus(today, ids);
              };
              return (
                <li key={x.id} className="focus-item">
                  <span className="focus-num" aria-hidden>{i + 1}</span>
                  <input type="checkbox" className={`checkbox-round prio-${x.priority}`} checked={x.status === 'done'} aria-label={`${x.title} ${x.status === 'done' ? 'wieder öffnen' : 'erledigen'}`} onChange={(e) => setTaskStatus(x.id, e.target.checked)} />
                  <button type="button" className="row-button" onClick={() => setOpenTask(x.id)}>
                    <span className="row-title" style={x.status === 'done' ? { textDecoration: 'line-through', color: 'var(--text-tertiary)' } : undefined}>{x.title}</span>
                    <span className="row-meta" style={{ display: 'flex', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}><PriorityLabel p={x.priority} />{x.dueDate && <span className={overdue ? 'overdue' : ''}>{formatRelativeDay(x.dueDate, today, s.locale)}{x.dueTime ? `, ${x.dueTime}` : ''}{overdue ? ' · überfällig' : ''}</span>}</span>
                  </button>
                  <Menu size="sm" label={`Aktionen für ${x.title}`} items={[
                    { label: t.common.moveUp, disabled: i === 0, onSelect: () => move(-1) },
                    { label: t.common.moveDown, disabled: i === validFocus.length - 1, onSelect: () => move(1) },
                    ...(overdue ? [{ heading: 'Überfällig' }, { label: 'Auf heute verschieben', onSelect: () => updateTask(x.id, { dueDate: today }) }, { label: 'Auf morgen verschieben', onSelect: () => updateTask(x.id, { dueDate: addDays(today, 1) }) }, { label: 'Überfällig lassen', onSelect: () => toast('Die Aufgabe bleibt unverändert.') }] : []),
                    { separator: true },
                    { label: 'Aus dem Fokus entfernen', onSelect: () => setFocus(today, (day?.focusTaskIds ?? []).filter((id) => id !== x.id)) },
                  ]} />
                </li>
              );
            })}
          </ol>
        )}
        {(day?.focusTaskIds.length ?? 0) > validFocus.length && <p className="xs muted" style={{ marginTop: 8 }}>Eine Fokus-Aufgabe wurde gelöscht und wird nicht mehr angezeigt.</p>}
      </section>
    ),
    reminders: () => dueReminders.length === 0 ? null : (
      <section className="card card-flush" aria-labelledby="w-rem">
        <div className="card-head" style={{ padding: '16px 20px 0' }}><h2 id="w-rem" className="card-title-row">{t.widget.reminders} · fällig</h2><Link to="/reminders" className="btn btn-sm btn-ghost">Alle</Link></div>
        <ul className="list">{dueReminders.slice(0, 4).map((r) => <ReminderItem key={r.id} r={r} now={now} locale={s.locale} />)}</ul>
      </section>
    ),
    habits: () => (
      <section className="card card-flush" aria-labelledby="w-habits">
        <div className="card-head" style={{ padding: '16px 20px 4px' }}><h2 id="w-habits" className="card-title-row"><ListChecks size={16} /> {t.widget.habits}</h2>{dueHabits.length > 0 && <span className="small muted num">{habitsDone}/{dueHabits.length} geschafft</span>}</div>
        {dueHabits.length === 0 ? <p className="small muted" style={{ padding: '0 20px 16px' }}>{habits.length ? 'Heute ist keine Gewohnheit geplant.' : <>Noch keine Gewohnheiten. <Link to="/habits">Jetzt anlegen</Link></>}</p> : (
          groupedHabits(dueHabits, groups).map(({ group, path, habits: hs }) => (
            <div key={group?.id ?? 'none'}>
              <div className="group-label" style={{ padding: '8px 16px 2px' }}>{path}</div>
              {hs.map((h) => <HabitTracker key={h.id} habit={h} date={today} today={today} log={logIdx.get(logId(h.id, 'day', today))} weekLogs={logs.filter((l) => l.habitId === h.id)} locale={s.locale} weekStart={s.weekStart} onEditDay={(d) => setEditDay({ habitId: h.id, date: d })} compact={s.density === 'compact'} />)}
            </div>
          ))
        )}
      </section>
    ),
    upcoming: () => {
      const in7 = addDays(today, 7);
      const items: { key: string; when: string; sort: string; title: string; kind: string; onClick: () => void }[] = [];
      for (const x of tasks) if (x.dueDate && x.dueDate > today && x.dueDate <= in7) items.push({ key: `t${x.id}`, sort: `${x.dueDate}T${x.dueTime ?? '99'}`, when: `${formatRelativeDay(x.dueDate, today, s.locale)}${x.dueTime ? `, ${x.dueTime}` : ''}`, title: x.title, kind: 'Aufgabe', onClick: () => setOpenTask(x.id) });
      for (const r of reminders) {
        const at = dueAt(r);
        if (at > now && at <= now + 2 * 86_400_000) {
          const wt = wallTimeOfInstant(at, r.timeZone);
          items.push({ key: `r${r.id}`, sort: `${wt.date}T${wt.time}`, when: `${formatRelativeDay(wt.date, today, s.locale)}, ${wt.time}`, title: r.title, kind: r.sourceType === 'note' ? 'Notiz-Erinnerung' : 'Erinnerung', onClick: () => navigate('/reminders') });
        }
      }
      const recName = new Map(recurring.map((r) => [r.id, r]));
      for (const p of plannedInRange(planned, today, in7)) {
        const r = recName.get(p.recurringId);
        items.push({ key: `p${p.id}`, sort: `${p.dueDate}T00`, when: formatRelativeDay(p.dueDate, today, s.locale), title: `${r?.title ?? 'Zahlung'} · ${formatMoney(p.amountMinor, p.currency, s.locale)}`, kind: 'Zahlung', onClick: () => navigate('/finance/recurring') });
      }
      items.sort((a, b) => (a.sort < b.sort ? -1 : 1));
      return (
        <section className="card" aria-labelledby="w-up">
          <div className="card-head"><h2 id="w-up" className="card-title-row"><CalendarClock size={16} /> {t.widget.upcoming}</h2><span className="small muted">7 Tage</span></div>
          {items.length === 0 ? <p className="small muted">Nichts Anstehendes in den nächsten sieben Tagen.</p> : (
            <ul className="list">{items.slice(0, 6).map((it) => <li key={it.key} className="row" style={{ padding: '6px 0' }}><span className="small muted num" style={{ width: 110, flex: 'none' }}>{it.when}</span><button type="button" className="row-button" onClick={it.onClick}><span className="row-title">{it.title}</span></button><span className="badge">{it.kind}</span></li>)}</ul>
          )}
          {items.length > 6 && <p className="xs muted" style={{ marginTop: 6 }}>+{items.length - 6} weitere</p>}
        </section>
      );
    },
    finance: () => {
      const totals = totalsByCurrency(monthTx);
      const main = totals.find((x) => x.currency === s.currency) ?? { currency: s.currency, income: 0, expense: 0, net: 0 };
      const others = totals.filter((x) => x.currency !== s.currency);
      const overall = budgetUsage(budgets, monthTx, mk).find((u) => u.budget.categoryId === null && u.budget.currency === s.currency);
      const next = plannedInRange(planned, today, addDays(today, 7));
      const fmt = (v: number, c = s.currency) => formatMoney(v, c, s.locale);
      return (
        <section className="card" aria-labelledby="w-fin">
          <div className="card-head"><h2 id="w-fin" className="card-title-row"><Wallet size={16} /> {t.widget.finance}</h2><Link to="/finance" className="btn btn-sm btn-ghost">Details</Link></div>
          <div className="metric-row">
            <div className="metric"><span className="metric-label">Einnahmen</span><span className="metric-value" style={{ fontSize: 18 }}><Money>{fmt(main.income)}</Money></span></div>
            <div className="metric"><span className="metric-label">Ausgaben</span><span className="metric-value" style={{ fontSize: 18 }}><Money>{fmt(main.expense)}</Money></span></div>
            <div className="metric"><span className="metric-label">Netto-Cashflow</span><span className="metric-value" style={{ fontSize: 18 }}><Money>{formatMoney(main.net, s.currency, s.locale, { signDisplay: 'exceptZero' })}</Money></span></div>
          </div>
          {overall && (
            <div className="stack-sm" style={{ marginTop: 14 }}>
              <div className="row small"><span>Gesamtbudget</span><span className="spacer" /><span className="num"><Money>{fmt(overall.spentMinor)}</Money> / <Money>{fmt(overall.budget.amountMinor)}</Money>{overall.percent !== null && ` · ${overall.percent} %`}</span></div>
              <ProgressBar value={overall.spentMinor} max={overall.budget.amountMinor} state={overall.status} label="Gesamtbudget genutzt" />
            </div>
          )}
          {others.length > 0 && <p className="xs muted" style={{ marginTop: 8 }}>Außerdem in anderen Währungen: {others.map((o) => `${fmt(o.net, o.currency)} netto`).join(', ')}</p>}
          {next.length > 0 && <p className="small" style={{ marginTop: 10 }}><span className="muted">Geplant (7 Tage):</span> {next.length} Zahlung{next.length === 1 ? '' : 'en'}</p>}
          <p className="xs muted" style={{ marginTop: 8 }}>Netto-Cashflow = erfasste Einnahmen minus Ausgaben dieses Monats. Kein Kontostand.</p>
        </section>
      );
    },
    suggestions: () => suggestions.length === 0 ? null : (
      <section className="card" aria-labelledby="w-sug">
        <div className="card-head"><h2 id="w-sug" className="card-title-row"><Lightbulb size={16} /> {t.widget.suggestions}</h2></div>
        <ul className="list stack-sm">
          {suggestions.slice(0, 4).map((sg) => (
            <li key={sg.id} className="row" style={{ alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p className="small" style={{ fontWeight: 550 }}>{sg.title}</p>
                <p className="xs muted">Warum: {sg.reason}</p>
                {sg.action && <Link to={sg.action.path} className="xs">{sg.action.label}</Link>}
              </div>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Hinweis ausblenden" onClick={() => updateSettings({ dismissedSuggestions: { ...s.dismissedSuggestions, [sg.id]: Date.now() } })}><X size={14} /></button>
            </li>
          ))}
        </ul>
      </section>
    ),
  };

  const order = s.dashboardWidgets.filter((w) => w.visible);
  return (
    <div className="page">
      <header className="today-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <p className="today-date">{formatDateKey(today, s.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
          <h1>{greeting(s.displayName)}</h1>
          <div className="intention">
            <Compass size={16} aria-hidden />
            <label htmlFor="intention" className="sr-only">Absicht für heute</label>
            <input id="intention" className="input-bare" placeholder="Eine Absicht für heute …" value={intentionValue} maxLength={200}
              onChange={(e) => setIntention(e.target.value)}
              onBlur={() => { if (intention !== null && intention !== (day?.intention ?? '')) void updateDay(today, { intention }).then(() => setIntention(null)); }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setPlanning(true)}>Tag planen</button>
          <button className="btn btn-ghost" onClick={() => setCustomizing(true)} aria-label="Startseite anpassen"><Settings2 size={16} /><span className="hide-mobile">Anpassen</span></button>
          <button className="btn btn-primary hide-mobile" onClick={() => openQuickAdd('task')}><Plus size={16} /> Erfassen</button>
        </div>
      </header>
      {(dueHabits.length > 0 || validFocus.length > 0) && (
        <p className="small muted" style={{ marginTop: -12, marginBottom: 20 }} aria-live="polite">
          Heute: {validFocus.length > 0 && <>{focusDone} von {validFocus.length} Fokus-Aufgaben erledigt</>}{validFocus.length > 0 && dueHabits.length > 0 && ' · '}{dueHabits.length > 0 && <>{habitsDone} von {dueHabits.length} geplanten Gewohnheiten geschafft</>}
        </p>
      )}
      <div className="dash-grid">
        {order.map((w) => {
          const node = widgets[w.id]();
          return node ? <div key={w.id} className={w.id === 'habits' ? '' : ''}>{node}</div> : null;
        })}
      </div>
      <FocusPicker open={picking} onClose={() => setPicking(false)} tasks={tasks} selected={day?.focusTaskIds ?? []} today={today} locale={s.locale} onSave={(ids) => setFocus(today, ids)} />
      <CustomizeDialog open={customizing} onClose={() => setCustomizing(false)} />
      <TaskEditor open={!!openTask} taskId={openTask} onClose={() => setOpenTask(null)} />
      <DayEditor habit={editDay ? habits.find((h) => h.id === editDay.habitId) ?? null : null} date={editDay?.date ?? null} onClose={() => setEditDay(null)} />
      <PlanningFlow open={planning} onClose={() => setPlanning(false)} onPickFocus={() => setPicking(true)} />
    </div>
  );
}

function CustomizeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useSettings();
  const list = s.dashboardWidgets;
  const save = (next: typeof list) => updateSettings({ dashboardWidgets: next });
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j]!, next[i]!];
    void save(next);
  };
  return (
    <Dialog open={open} onClose={onClose} title="Startseite anpassen" footer={<button className="btn btn-primary" onClick={onClose}>{t.common.done}</button>}>
      <p className="small muted">Blende Bereiche aus oder ändere ihre Reihenfolge. Leere Bereiche (z. B. ohne fällige Erinnerungen) erscheinen automatisch nicht.</p>
      <ul className="list card card-flush">
        {list.map((w, i) => (
          <li key={w.id} className="list-row">
            <span style={{ flex: 1, color: w.visible ? undefined : 'var(--text-tertiary)' }}>{t.widget[w.id]}</span>
            <button className="icon-btn icon-btn-sm" aria-label={w.visible ? `${t.widget[w.id]} ausblenden` : `${t.widget[w.id]} einblenden`} aria-pressed={w.visible} onClick={() => save(list.map((x) => (x.id === w.id ? { ...x, visible: !x.visible } : x)))}>{w.visible ? <Eye size={16} /> : <EyeOff size={16} />}</button>
            <button className="icon-btn icon-btn-sm" aria-label={`${t.widget[w.id]} nach oben`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
            <button className="icon-btn icon-btn-sm" aria-label={`${t.widget[w.id]} nach unten`} disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
          </li>
        ))}
      </ul>
      <div className="field">
        <span className="label">Dichte</span>
        <div className="segmented" role="group" aria-label="Dichte">
          <button type="button" aria-pressed={s.density === 'comfortable'} onClick={() => updateSettings({ density: 'comfortable' })}>Komfortabel</button>
          <button type="button" aria-pressed={s.density === 'compact'} onClick={() => updateSettings({ density: 'compact' })}>Kompakt</button>
        </div>
      </div>
    </Dialog>
  );
}
