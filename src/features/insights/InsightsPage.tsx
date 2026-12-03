import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft, ChevronRight, FileText, Lightbulb, X } from 'lucide-react';
import { db } from '../../db/db';
import { addDays, formatDateKey, startOfWeek, zonedWallTimeToEpoch, deviceTimeZone } from '../../domain/dates';
import { computeSuggestions, weeklyReview, type WeeklyReview } from '../../domain/insights';
import { computeStats, indexLogs } from '../../domain/habits';
import { formatMoney } from '../../domain/money';
import { createNote } from '../../db/services/notes';
import { updateSettings } from '../../db/services/settings';
import { useNow, useSettings, useToday } from '../../app/context';
import { Money, PageHeader } from '../../ui/Basics';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';

function pct(v: number | null) {
  return v === null ? t.common.notEnoughData : `${Math.round(v * 100)} %`;
}

function reviewToMarkdown(r: WeeklyReview, locale: string): string {
  const list = (items: string[]) => items.map((x) => `- ${x}`).join('\n');
  const parts = [
    `Automatisch erstellte Zusammenfassung für ${formatDateKey(r.start, locale)} – ${formatDateKey(r.end, locale)}. Du kannst sie frei bearbeiten.`,
    '## Aufgaben',
    list([`${r.tasksCompleted} erledigt (Vorwoche: ${r.tasksCompletedPrev})`, `${r.tasksOverdue} aktuell überfällig`]),
    '## Gewohnheiten',
    list(r.habits.length ? [`Gesamt: ${pct(r.habitConsistency)}`, ...r.habits.map((x) => `${x.name}: ${x.done} von ${x.eligible}${x.skipped ? ` (${x.skipped} übersprungen)` : ''}`)] : ['Keine auswertbaren Gewohnheiten in dieser Woche.']),
  ];
  if (r.metricChanges.length) parts.push('## Messwerte im Vergleich zur Vorwoche', list(r.metricChanges.map((m) => `${m.habit} – ${m.metric}: ${m.thisWeek} ${m.unit} (Vorwoche ${m.prevWeek} ${m.unit})`)));
  parts.push('## Finanzen', list(r.expenses.length ? r.expenses.map((e) => `Ausgaben ${formatMoney(e.thisWeek, e.currency, locale)} (Vorwoche ${formatMoney(e.prevWeek, e.currency, locale)})`) : ['Keine Ausgaben erfasst.']));
  if (r.budgets.length) parts.push(list(r.budgets.map((b) => `${b.label}: ${b.percent === null ? 'Budget 0' : `${b.percent} % genutzt`}`)));
  parts.push('## Notizen', list([`${r.notesCreated} neu, ${r.notesUpdated} bearbeitet`]), '## Meine Gedanken', '');
  return parts.join('\n\n');
}

export default function InsightsPage() {
  const s = useSettings();
  const today = useToday();
  const now = useNow(60_000);
  const toast = useToast();
  const navigate = useNavigate();
  const [weekStart, setWeekStart] = useState(startOfWeek(addDays(today, -7), s.weekStart));
  const from = addDays(weekStart, -7);
  const to = addDays(weekStart, 6);
  const data = useLiveQuery(async () => {
    const [tasks, habits, logs, transactions, budgets, notes, projects, planned, recurring, categories] = await Promise.all([
      db.tasks.toArray(), db.habits.toArray(), db.habitLogs.toArray(), db.transactions.where('date').between(from, to, true, true).toArray(),
      db.budgets.toArray(), db.notes.toArray(), db.projects.toArray(), db.planned.toArray(), db.recurring.toArray(), db.categories.toArray(),
    ]);
    return { tasks, habits, logs, transactions, budgets, notes, projects, planned, recurring, categories };
  }, [from, to]);

  const tz = deviceTimeZone();
  const review = useMemo(() => data && weeklyReview({
    start: weekStart, today, weekStart: s.weekStart, tasks: data.tasks, habits: data.habits, logs: data.logs, transactions: data.transactions, budgets: data.budgets, notes: data.notes,
    categoryName: (id) => data.categories.find((c) => c.id === id)?.name ?? 'Kategorie',
    dayStartMs: (d) => zonedWallTimeToEpoch(d, '00:00', tz),
  }), [data, weekStart, today, s.weekStart, tz]);
  const consistency = useMemo(() => {
    if (!data) return [];
    const idx = indexLogs(data.logs);
    return data.habits.filter((h) => !h.archived).map((h) => ({ h, st: computeStats(h, idx, today, s.weekStart) }));
  }, [data, today, s.weekStart]);
  const hasData = !!data && (data.tasks.length + data.notes.length + data.habits.length + data.transactions.length > 0);
  const suggestionsAll = data ? computeSuggestions({ today, nowMs: now, tasks: data.tasks, projects: data.projects, planned: data.planned, recurring: data.recurring, settings: { ...s, dismissedSuggestions: {} }, hasData }) : [];
  const suggestions = suggestionsAll.filter((x) => !s.dismissedSuggestions[x.id]);
  const dismissedCount = suggestionsAll.length - suggestions.length;
  const isCurrent = weekStart === startOfWeek(today, s.weekStart);

  const saveAsNote = async () => {
    if (!review) return;
    const n = await createNote({ title: `Wochenrückblick ${formatDateKey(review.start, s.locale, { day: 'numeric', month: 'short' })} – ${formatDateKey(review.end, s.locale, { day: 'numeric', month: 'short', year: 'numeric' })}`, body: reviewToMarkdown(review, s.locale), properties: { typ: 'Wochenrückblick', von: review.start, bis: review.end } });
    toast('Rückblick als Notiz gespeichert');
    navigate(`/notes/${n.id}`);
  };

  return (
    <div className="page">
      <PageHeader title={t.nav.insights} subtitle="Nachvollziehbare Auswertungen — lokal berechnet, ohne Spekulation." />
      <div className="stack-lg">
        <section aria-labelledby="rev-h" className="stack">
          <div className="row-wrap">
            <h2 id="rev-h" style={{ flex: '1 1 100%' }}>Wochenrückblick</h2>
            <div className="period-nav">
              <button className="icon-btn" aria-label="Vorherige Woche" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft size={18} /></button>
              <span aria-live="polite" className="num period-nav-label">{formatDateKey(weekStart, s.locale, { day: 'numeric', month: 'short' })} – {formatDateKey(to, s.locale, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              <button className="icon-btn" aria-label="Nächste Woche" disabled={isCurrent} onClick={() => setWeekStart(addDays(weekStart, 7))}><ChevronRight size={18} /></button>
            </div>
            <button className="btn" onClick={saveAsNote} disabled={!review}><FileText size={15} /> Als Notiz speichern</button>
          </div>
          {isCurrent && <p className="small muted">Die aktuelle Woche ist noch nicht abgeschlossen; Werte sind vorläufig.</p>}
          {review && (
            <div className="grid-3 stat-grid">
              <div className="card metric"><span className="metric-label">Aufgaben erledigt</span><span className="metric-value">{review.tasksCompleted}</span><span className="metric-sub">Vorwoche: {review.tasksCompletedPrev} · {review.tasksOverdue} aktuell überfällig</span></div>
              <div className="card metric"><span className="metric-label">Gewohnheiten</span><span className="metric-value">{review.habitConsistency === null ? '—' : `${Math.round(review.habitConsistency * 100)} %`}</span><span className="metric-sub">{review.habitConsistency === null ? t.common.notEnoughData : `${review.habits.reduce((a, h) => a + h.done, 0)} von ${review.habits.reduce((a, h) => a + h.eligible, 0)} geplanten Terminen; Übersprungenes nicht mitgezählt`}</span></div>
              <div className="card metric"><span className="metric-label">Notizen</span><span className="metric-value">{review.notesCreated}</span><span className="metric-sub">neu · {review.notesUpdated} bearbeitet</span></div>
              {review.expenses.length === 0 ? <div className="card metric"><span className="metric-label">Ausgaben</span><span className="metric-value">—</span><span className="metric-sub">Keine Buchungen in dieser oder der Vorwoche</span></div> : review.expenses.map((e) => (
                <div key={e.currency} className="card metric"><span className="metric-label">Ausgaben ({e.currency})</span><span className="metric-value"><Money>{formatMoney(e.thisWeek, e.currency, s.locale)}</Money></span><span className="metric-sub">Vorwoche: <Money>{formatMoney(e.prevWeek, e.currency, s.locale)}</Money></span></div>
              ))}
              {review.budgets.length > 0 && <div className="card metric"><span className="metric-label">Budgets im Monat</span><span className="metric-value" style={{ fontSize: 16 }}>{review.budgets.filter((b) => b.status === 'over').length} überschritten</span><span className="metric-sub">{review.budgets.map((b) => `${b.label}: ${b.percent ?? '–'} %`).join(' · ')}</span></div>}
              {review.metricChanges.length > 0 && <div className="card metric" style={{ gridColumn: 'span 1' }}><span className="metric-label">Messwerte vs. Vorwoche</span><ul className="list small" style={{ marginTop: 4 }}>{review.metricChanges.map((m) => <li key={m.habit}>{m.habit}: {m.thisWeek} {m.unit} <span className="muted">(vorher {m.prevWeek})</span></li>)}</ul></div>}
            </div>
          )}
          {review && review.metricChanges.length === 0 && <p className="xs muted">Vergleiche von Messwerten erscheinen, sobald für eine Gewohnheit in beiden Wochen Werte vorliegen. Aline nennt Veränderungen, aber keine vermuteten Ursachen.</p>}
        </section>

        <section aria-labelledby="sug-h" className="card">
          <div className="card-head"><h2 id="sug-h" className="card-title-row"><Lightbulb size={16} /> Hinweise</h2>{dismissedCount > 0 && <button className="btn btn-sm btn-ghost" onClick={() => updateSettings({ dismissedSuggestions: {} })}>{dismissedCount} ausgeblendete wieder zeigen</button>}</div>
          {suggestions.length === 0 ? <p className="small muted">Gerade keine Hinweise.</p> : (
            <ul className="list stack">{suggestions.map((sg) => (
              <li key={sg.id} className="row" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1 }}><p style={{ fontWeight: 550 }}>{sg.title}</p><p className="small muted">Warum: {sg.reason}</p>{sg.action && <Link className="small" to={sg.action.path}>{sg.action.label}</Link>}</div>
                <button className="icon-btn icon-btn-sm" aria-label="Hinweis ausblenden" onClick={() => updateSettings({ dismissedSuggestions: { ...s.dismissedSuggestions, [sg.id]: Date.now() } })}><X size={14} /></button>
              </li>
            ))}</ul>
          )}
        </section>

        <section aria-labelledby="cons-h">
          <h2 id="cons-h" style={{ marginBottom: 12 }}>Gewohnheiten im Überblick</h2>
          {consistency.length === 0 ? <p className="small muted">Noch keine Gewohnheiten.</p> : (
            <div className="card card-flush" style={{ overflowX: 'auto' }}>
              <table className="data">
                <thead><tr><th>Gewohnheit</th><th className="num">Aktuelle Serie</th><th className="num">Längste Serie</th><th className="num">Erfolgsquote</th><th className="num">Übersprungen</th></tr></thead>
                <tbody>{consistency.map(({ h, st }) => <tr key={h.id}><td><Link to={`/habits/${h.id}`}>{h.name}</Link></td><td className="num">{st.currentStreak}</td><td className="num">{st.longestStreak}</td><td className="num">{st.completionRate === null ? '—' : `${Math.round(st.completionRate * 100)} %`}</td><td className="num">{st.skipped}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <p className="xs muted" style={{ marginTop: 8 }}>Erfolgsquote = geschaffte ÷ (geschaffte + verpasste + als nicht geschafft markierte) abgeschlossene Zeiträume. Pausen, übersprungene und noch laufende Zeiträume zählen nicht. „—“ bedeutet: noch nicht genug Daten.</p>
        </section>
      </div>
    </div>
  );
}
