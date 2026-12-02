import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, ChevronLeft, ChevronRight, Pencil, Trash2, Plus, X } from 'lucide-react';
import { db } from '../../db/db';
import { NONE } from '../../ui/empty';
import { addPause, deleteHabit, removePause, restoreHabit, updateHabit } from '../../db/services/habits';
import { computeStats, dayState, logId, primaryMetric, versionAt, indexLogs, evaluatePeriods } from '../../domain/habits';
import { addDays, addMonthKey, formatDateKey, monthGrid, monthKey, rangeDays, weekdayNames } from '../../domain/dates';
import { useSettings, useToday } from '../../app/context';
import { EmptyState, Loading, PageHeader } from '../../ui/Basics';
import { BarChart } from '../../ui/Charts';
import { HabitIcon } from '../../ui/HabitIcon';
import { useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { HabitEditor } from './HabitEditor';
import { DayEditor } from './DayEditor';
import { groupPath } from './groups';
import { describeSchedule, formatMetricValue, formatQty } from './format';
import { RemindersInline } from '../shared/RemindersInline';
import { LinksPanel } from '../shared/LinksPanel';

const MILESTONES = [7, 30, 100, 365];

export default function HabitDetailPage() {
  const { id = '' } = useParams();
  const s = useSettings();
  const today = useToday();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const editing = params.get('edit') === '1';
  const [month, setMonth] = useState(monthKey(today));
  const [editDay, setEditDay] = useState<string | null>(null);
  const [pauseFrom, setPauseFrom] = useState(today);
  const [pauseTo, setPauseTo] = useState(addDays(today, 7));
  const habit = useLiveQuery(() => db.habits.get(id).then((h) => h ?? null), [id]);
  const groups = useLiveQuery(() => db.habitGroups.toArray(), []) ?? NONE;
  const logs = useLiveQuery(() => db.habitLogs.where('habitId').equals(id).toArray(), [id]) ?? NONE;
  const idx = useMemo(() => indexLogs(logs), [logs]);
  const stats = useMemo(() => (habit ? computeStats(habit, idx, today, s.weekStart) : null), [habit, idx, today, s.weekStart]);

  if (habit === undefined) return <Loading />;
  if (habit === null) return <div className="page"><EmptyState title="Gewohnheit nicht gefunden">Sie wurde vielleicht gelöscht.</EmptyState><div className="row" style={{ justifyContent: 'center' }}><Link className="btn" to="/habits">Zu den Gewohnheiten</Link></div></div>;

  const version = versionAt(habit, today < habit.startDate ? habit.startDate : today);
  const pm = primaryMetric(habit);
  const path = groupPath(groups, habit.groupId);
  const days = monthGrid(month, s.weekStart);
  const names = weekdayNames(s.locale, s.weekStart, 'short');
  const last30 = rangeDays(addDays(today, -29), today);
  const notes = logs.filter((l) => l.note).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 20);
  const recentPeriods = stats ? evaluatePeriods(habit, idx, today, s.weekStart, addDays(today, -90)).filter((p) => p.state === 'skipped' || p.state === 'missed' || p.state === 'failed').slice(-10).reverse() : [];

  const remove = async () => {
    if (!(await confirm({ title: `„${habit.name}“ löschen?`, body: 'Die Gewohnheit und ihr gesamter Verlauf werden gelöscht. Archivieren behält den Verlauf.', confirmLabel: 'Löschen', danger: true }))) return;
    const snap = await deleteHabit(habit.id);
    navigate('/habits');
    if (snap) toast('Gewohnheit gelöscht', { undo: () => restoreHabit(snap) });
  };

  return (
    <div className="page page-narrow" style={{ maxWidth: 1040 }}>
      <PageHeader
        title={<span className="row" style={{ gap: 12 }}><HabitIcon name={habit.icon} color={habit.color} size={20} />{habit.name}</span>}
        subtitle={<>{describeSchedule(version.schedule, habit, s.locale)}{pm && version.targets[pm.id] ? ` · Ziel ${formatMetricValue(pm, version.targets[pm.id]!, s.locale)}` : ''}{habit.archived ? ' · archiviert' : ''}</>}
        actions={<>
          <button className="btn" onClick={() => setParams({ edit: '1' })}><Pencil size={15} /> {t.common.edit}</button>
          <button className="btn" onClick={() => updateHabit(habit.id, { archived: !habit.archived })}><Archive size={15} /> {habit.archived ? t.common.unarchive : t.common.archive}</button>
          <button className="btn btn-danger" onClick={remove}><Trash2 size={15} /> {t.common.delete}</button>
        </>}>
        <nav className="breadcrumbs" aria-label="Pfad" style={{ marginBottom: 4 }}>
          <Link to="/habits">{t.nav.habits}</Link>
          {path.map((g) => <span key={g.id} className="row" style={{ gap: 4 }}>›<Link to={`/habits?group=${g.id}`}>{g.name}</Link></span>)}
        </nav>
      </PageHeader>
      {habit.description && <p className="muted" style={{ marginTop: -12, marginBottom: 20 }}>{habit.description}</p>}

      <div className="stack-lg">
        <section className="card" aria-labelledby="stats-h">
          <h2 id="stats-h" className="sr-only">Statistik</h2>
          {stats && (
            <div className="metric-row">
              <div className="metric"><span className="metric-label">Aktuelle Serie</span><span className="metric-value">{stats.currentStreak}</span><span className="metric-sub">{stats.periodUnit === 'week' ? 'Wochen' : 'geplante Tage'} in Folge</span></div>
              <div className="metric"><span className="metric-label">Längste Serie</span><span className="metric-value">{stats.longestStreak}</span><span className="metric-sub">{stats.periodUnit === 'week' ? 'Wochen' : 'Tage'}</span></div>
              <div className="metric"><span className="metric-label">Erfolgsquote</span><span className="metric-value">{stats.completionRate === null ? '—' : `${Math.round(stats.completionRate * 100)} %`}</span><span className="metric-sub">{stats.completionRate === null ? t.common.notEnoughData : `${stats.done} von ${stats.closedEligible} abgeschlossenen ${stats.periodUnit === 'week' ? 'Wochen' : 'Tagen'}`}</span></div>
              <div className="metric"><span className="metric-label">Nicht geschafft / übersprungen</span><span className="metric-value">{stats.missed + stats.failed} / {stats.skipped}</span><span className="metric-sub">Übersprungene zählen nicht zur Quote</span></div>
            </div>
          )}
          {stats?.current && (
            <p className="small muted" style={{ marginTop: 14 }}>
              Aktueller Zeitraum (vorläufig): <strong className={`state-${stats.current.state}`}>{t.habitState[stats.current.state]}</strong>
              {stats.current.progress && ` · ${formatQty(stats.current.progress.value, s.locale)} von ${formatQty(stats.current.progress.required, s.locale)} ${stats.current.progress.unit === 'days' ? 'Tagen' : ''}`}
              {' '}— zählt erst nach Ablauf zur Statistik.
            </p>
          )}
          {stats && MILESTONES.some((m) => stats.longestStreak >= m) && (
            <p className="small" style={{ marginTop: 8 }}>Erreichte Meilensteine: {MILESTONES.filter((m) => stats.longestStreak >= m).map((m) => <span key={m} className="badge badge-success" style={{ marginRight: 4 }}>{m} in Folge</span>)}</p>
          )}
        </section>

        <section aria-labelledby="cal-h" className="stack">
          <div className="row">
            <h2 id="cal-h" style={{ flex: 1 }}>Verlauf</h2>
            <button type="button" className="icon-btn" aria-label="Vorheriger Monat" onClick={() => setMonth(addMonthKey(month, -1))}><ChevronLeft size={18} /></button>
            <span aria-live="polite" style={{ minWidth: 130, textAlign: 'center' }}>{formatDateKey(`${month}-01`, s.locale, { month: 'long', year: 'numeric' })}</span>
            <button type="button" className="icon-btn" aria-label="Nächster Monat" disabled={month >= monthKey(today)} onClick={() => setMonth(addMonthKey(month, 1))}><ChevronRight size={18} /></button>
          </div>
          <div className="cal" role="grid" aria-label="Monatskalender">
            {names.map((n) => <div key={n} className="cal-head" role="columnheader">{n}</div>)}
            {days.map((d) => {
              const log = idx.get(logId(habit.id, 'day', d));
              const st = dayState(habit, d, log, today);
              const v = pm && log ? log.values[pm.id] : undefined;
              const editable = d <= today && st !== 'inactive';
              return (
                <div key={d} role="gridcell" className={`cal-cell ${d.slice(0, 7) !== month ? 'outside' : ''}`} style={{ minHeight: 64, alignItems: 'center' }}>
                  <button type="button" className="dot" data-state={st === 'none' ? 'unscheduled' : st} data-today={d === today} disabled={!editable} onClick={() => setEditDay(d)}
                    aria-label={`${formatDateKey(d, s.locale, { weekday: 'long', day: 'numeric', month: 'long' })}: ${t.habitState[st]}${typeof v === 'number' && pm ? `, ${formatMetricValue(pm, v, s.locale)}` : ''}${log?.note ? ', mit Notiz' : ''}`}>
                    {Number(d.slice(8))}
                  </button>
                  {typeof v === 'number' && pm && <span className="xs muted num">{pm.kind === 'duration' ? `${Math.round(v / 60)}′` : formatQty(v, s.locale)}</span>}
                </div>
              );
            })}
          </div>
          <p className="xs muted">Tippe auf einen Tag, um Werte, Ergebnis oder eine Notiz nachzutragen oder zu korrigieren.</p>
        </section>

        {pm && (
          <section className="card" aria-labelledby="chart-h">
            <h2 id="chart-h" style={{ marginBottom: 12 }}>{pm.name} · letzte 30 Tage</h2>
            {(() => {
              const values = last30.map((d) => {
                const v = idx.get(logId(habit.id, 'day', d))?.values[pm.id];
                return typeof v === 'number' ? (pm.kind === 'duration' ? Math.round(v / 60) : v) : 0;
              });
              const withData = values.filter((v) => v > 0);
              if (!withData.length) return <p className="muted small">{t.common.notEnoughData}</p>;
              const target = version.targets[pm.id];
              const avg = withData.reduce((a, b) => a + b, 0) / withData.length;
              const unit = pm.kind === 'duration' ? 'min' : pm.unit ?? '';
              return <BarChart labels={last30.map((d, i) => (i % 5 === 0 ? d.slice(8) + '.' : ''))} series={[{ key: 'v', label: pm.name, className: 'bar', values }]} format={(v) => `${formatQty(v, s.locale)} ${unit}`}
                target={target ? { value: pm.kind === 'duration' ? Math.round(target / 60) : target, label: 'Tagesziel' } : undefined}
                summary={`An ${withData.length} von 30 Tagen erfasst. Durchschnitt an erfassten Tagen: ${formatQty(avg, s.locale)} ${unit}.`} />;
            })()}
          </section>
        )}

        <div className="grid-2">
          <section className="card stack-sm" aria-labelledby="obs-h">
            <h2 id="obs-h" style={{ fontSize: 15 }}>Beobachtungen</h2>
            {notes.length === 0 ? <p className="small muted">Notizen zu einzelnen Tagen erscheinen hier. Füge sie über einen Tag im Verlauf hinzu.</p> : (
              <ul className="list stack-sm">{notes.map((l) => <li key={l.id} className="small"><button type="button" className="btn-ghost" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', color: 'var(--text-secondary)' }} onClick={() => setEditDay(l.date)}>{formatDateKey(l.date, s.locale)}</button><p style={{ whiteSpace: 'pre-wrap' }}>{l.note}</p></li>)}</ul>
            )}
          </section>
          <section className="card stack-sm" aria-labelledby="miss-h">
            <h2 id="miss-h" style={{ fontSize: 15 }}>Übersprungen & nicht geschafft (90 Tage)</h2>
            {recentPeriods.length === 0 ? <p className="small muted">Nichts zu sehen.</p> : (
              <ul className="list stack-sm">{recentPeriods.map((p) => <li key={p.start} className="row small"><span className={`state-pill state-${p.state}`}>{t.habitState[p.state]}</span><span className="muted">{p.kind === 'week' ? `Woche ab ${formatDateKey(p.start, s.locale)}` : formatDateKey(p.start, s.locale, { weekday: 'short', day: 'numeric', month: 'short' })}</span></li>)}</ul>
            )}
          </section>
        </div>

        <section className="card stack-sm" aria-labelledby="pause-h">
          <h2 id="pause-h" style={{ fontSize: 15 }}>Pausen</h2>
          <p className="xs muted">In einer Pause ist die Gewohnheit nicht geplant. Pausierte Tage zählen weder als geschafft noch als verpasst — anders als „Überspringen“, das einen einzelnen geplanten Termin ausnimmt.</p>
          <ul className="list stack-sm">
            {habit.pauses.map((p) => <li key={p.id} className="row small"><span className="num">{formatDateKey(p.from, s.locale)} – {formatDateKey(p.to, s.locale)}</span><button className="icon-btn icon-btn-sm" aria-label="Pause entfernen" onClick={() => removePause(habit.id, p.id)}><X size={14} /></button></li>)}
          </ul>
          <div className="row-wrap">
            <label className="sr-only" htmlFor="p-from">Von</label><input id="p-from" type="date" className="input" style={{ width: 'auto' }} value={pauseFrom} onChange={(e) => setPauseFrom(e.target.value)} />
            <span>bis</span>
            <label className="sr-only" htmlFor="p-to">Bis</label><input id="p-to" type="date" className="input" style={{ width: 'auto' }} value={pauseTo} onChange={(e) => setPauseTo(e.target.value)} />
            <button className="btn btn-sm" onClick={() => addPause(habit.id, pauseFrom, pauseTo)}><Plus size={14} /> Pause hinzufügen</button>
          </div>
        </section>

        <div className="grid-2">
          <section className="card"><RemindersInline sourceType="habit" sourceId={habit.id} title={habit.name} /></section>
          <section className="card"><LinksPanel self={{ type: 'habit', id: habit.id }} /></section>
        </div>
      </div>
      <HabitEditor open={editing} habitId={habit.id} onClose={() => setParams({})} />
      <DayEditor habit={editDay ? habit : null} date={editDay} onClose={() => setEditDay(null)} />
    </div>
  );
}
