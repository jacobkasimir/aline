import { useMemo, useState } from 'react';
import { Link, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Plus, Repeat, Wallet } from 'lucide-react';
import { db } from '../../db/db';
import type { FinanceCategory, PlannedOccurrence, RecurringTransaction, TxType } from '../../db/types';
import { carryBudgets, confirmPlanned, createCategory, createRecurring, deleteCategory, deleteRecurring, reschedulePlanned, setBudget, skipPlanned, unskipPlanned, updateCategory, updateRecurring } from '../../db/services/finance';
import { updateSettings } from '../../db/services/settings';
import { addDays, addMonthKey, endOfMonth, formatDateKey, monthKey, type MonthKey } from '../../domain/dates';
import { budgetUsage, monthlyTrend, plannedInRange, recurringEstimates, spendingByCategory, totalsByCurrency } from '../../domain/finance';
import { formatMoney, SUPPORTED_CURRENCIES } from '../../domain/money';
import { nextOccurrence, type RecurrenceRule } from '../../domain/recurrence';
import { useSettings, useToday } from '../../app/context';
import { Callout, EmptyState, Money, PageHeader, ProgressBar, Segmented } from '../../ui/Basics';
import { BarChart, HBarList } from '../../ui/Charts';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { MoneyInput } from '../../ui/inputs';
import { PromptDialog } from '../../ui/PromptDialog';
import { RecurrenceEditor, describeRule } from '../../ui/RecurrenceEditor';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { PERIOD_SWIPE_CLASS, usePeriodSwipe } from '../../ui/gestures';
import { TxEditor } from './TxEditor';
import { transactionsCsv } from './csvExport';
import { downloadFile } from '../settings/storage';

const TABS = [
  { path: '/finance', label: 'Überblick' },
  { path: '/finance/transactions', label: 'Buchungen' },
  { path: '/finance/recurring', label: 'Wiederkehrend & Abos' },
  { path: '/finance/budgets', label: 'Budgets' },
  { path: '/finance/categories', label: 'Kategorien' },
];

export default function FinancePage() {
  const { pathname } = useLocation();
  const [creating, setCreating] = useState<TxType | null>(null);
  return (
    <div className="page">
      <PageHeader title={t.nav.finance} subtitle="Manuelle, genaue Übersicht über Einnahmen und Ausgaben."
        actions={<><button className="btn" onClick={() => setCreating('income')}><ArrowUp size={16} /> Einnahme</button><button className="btn btn-primary" onClick={() => setCreating('expense')}><ArrowDown size={16} /> Ausgabe</button></>} />
      <nav className="tabs" aria-label="Finanzbereiche">
        {TABS.map((tab) => <Link key={tab.path} to={tab.path} aria-current={pathname === tab.path ? 'page' : undefined}>{tab.label}</Link>)}
      </nav>
      <Routes>
        <Route index element={<Overview />} />
        <Route path="transactions" element={<Transactions />} />
        <Route path="recurring" element={<RecurringView />} />
        <Route path="budgets" element={<Budgets />} />
        <Route path="categories" element={<Categories />} />
      </Routes>
      <TxEditor open={!!creating} txId={null} defaultType={creating ?? 'expense'} onClose={() => setCreating(null)} />
    </div>
  );
}

function useCategories() {
  return useLiveQuery(() => db.categories.orderBy('order').toArray(), []) ?? [];
}

function catName(cats: FinanceCategory[], id: string | null): string {
  return id ? cats.find((c) => c.id === id)?.name ?? 'Gelöschte Kategorie' : 'Ohne Kategorie';
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function Overview() {
  const s = useSettings();
  const today = useToday();
  const [mode, setMode] = useState<'month' | 'year'>('month');
  const [anchor, setAnchor] = useState(monthKey(today));
  const year = anchor.slice(0, 4);
  const from = mode === 'month' ? `${anchor}-01` : `${year}-01-01`;
  const to = mode === 'month' ? endOfMonth(`${anchor}-01`) : `${year}-12-31`;
  const txs = useLiveQuery(() => db.transactions.where('date').between(from, to, true, true).toArray(), [from, to]);
  const trendFrom = mode === 'month' ? `${addMonthKey(anchor, -5)}-01` : `${year}-01-01`;
  const trendTxs = useLiveQuery(() => db.transactions.where('date').between(trendFrom, to, true, true).toArray(), [trendFrom, to]) ?? [];
  const planned = useLiveQuery(() => db.planned.where('dueDate').between(from, to, true, true).toArray(), [from, to]) ?? [];
  const budgets = useLiveQuery(() => db.budgets.where('month').equals(anchor).toArray(), [anchor]) ?? [];
  const cats = useCategories();
  const fmt = (v: number, c = s.currency) => formatMoney(v, c, s.locale);
  // Swipe left/right over the overview = the ‹ › buttons.
  const period = usePeriodSwipe<HTMLDivElement>({ onPrev: () => setAnchor((a) => addMonthKey(a, mode === 'month' ? -1 : -12)), onNext: () => setAnchor((a) => addMonthKey(a, mode === 'month' ? 1 : 12)) });
  if (!txs) return null;
  const totals = totalsByCurrency(txs);
  const currencies = totals.length ? totals.map((x) => x.currency) : [s.currency];
  const futurePlanned = planned.filter((p) => p.status === 'planned' && p.dueDate >= today);
  const months: MonthKey[] = mode === 'month' ? Array.from({ length: 6 }, (_, i) => addMonthKey(anchor, i - 5)) : Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const trend = monthlyTrend(trendTxs, s.currency, months);
  const byCat = spendingByCategory(txs, s.currency);
  const usage = mode === 'month' ? budgetUsage(budgets, txs, anchor) : [];
  const label = mode === 'month' ? formatDateKey(`${anchor}-01`, s.locale, { month: 'long', year: 'numeric' }) : year;
  const totalTrendExp = trend.reduce((a, b) => a + b.expense, 0);
  const totalTrendInc = trend.reduce((a, b) => a + b.income, 0);

  return (
    <div className="stack-lg">
      <div className="row-wrap">
        <Segmented label="Zeitraum" value={mode} onChange={setMode} options={[{ value: 'month', label: 'Monat' }, { value: 'year', label: 'Jahr' }]} />
        <div className="period-nav">
          <button className="icon-btn" aria-label="Vorheriger Zeitraum" onClick={() => period.go(-1)}><ChevronLeft size={18} /></button>
          <h2 aria-live="polite" className="period-nav-label">{label}</h2>
          <button className="icon-btn" aria-label="Nächster Zeitraum" onClick={() => period.go(1)}><ChevronRight size={18} /></button>
        </div>
        {anchor !== monthKey(today) && <button className="btn btn-sm" onClick={() => setAnchor(monthKey(today))}>Aktuell</button>}
      </div>
      <div ref={period.ref} className={`stack-lg ${PERIOD_SWIPE_CLASS}`} {...period.handlers}>

      {currencies.map((c) => {
        const tt = totals.find((x) => x.currency === c) ?? { income: 0, expense: 0, net: 0 };
        const fp = futurePlanned.filter((p) => p.currency === c);
        const plannedOut = fp.reduce((a, p) => a + p.amountMinor, 0);
        return (
          <section key={c} className="card" aria-label={`Summen in ${c}`}>
            {currencies.length > 1 && <p className="small muted" style={{ marginBottom: 8 }}>Währung {c} — Summen werden nie über Währungen hinweg addiert.</p>}
            <div className="metric-row">
              <div className="metric"><span className="metric-label">Einnahmen (erfasst)</span><span className="metric-value"><Money className={tt.income > 0 ? 'amount-in' : ''}>{fmt(tt.income, c)}</Money></span></div>
              <div className="metric"><span className="metric-label">Ausgaben (erfasst)</span><span className="metric-value"><Money>{fmt(tt.expense, c)}</Money></span></div>
              <div className="metric"><span className="metric-label">Netto-Cashflow</span><span className="metric-value"><Money>{formatMoney(tt.net, c, s.locale, { signDisplay: 'exceptZero' })}</Money></span><span className="metric-sub">Einnahmen minus Ausgaben im Zeitraum – kein Kontostand</span></div>
              {fp.length > 0 && <div className="metric"><span className="metric-label">Noch geplant</span><span className="metric-value" style={{ color: 'var(--text-secondary)' }}><Money>{fmt(plannedOut, c)}</Money></span><span className="metric-sub">{fp.length} wiederkehrende Posten, noch nicht gebucht</span></div>}
            </div>
          </section>
        );
      })}

      <div className="grid-2">
        <section className="card" aria-labelledby="f-cat">
          <h2 id="f-cat" style={{ fontSize: 15, marginBottom: 12 }}>Ausgaben nach Kategorie ({s.currency})</h2>
          {byCat.length === 0 ? <p className="small muted">Keine Ausgaben in diesem Zeitraum.</p> : <HBarList label="Ausgaben nach Kategorie" items={byCat.map((x) => ({ label: catName(cats, x.categoryId), value: x.amountMinor }))} format={(v) => fmt(v)} />}
        </section>
        <section className="card" aria-labelledby="f-trend">
          <h2 id="f-trend" style={{ fontSize: 15, marginBottom: 12 }}>Verlauf ({s.currency})</h2>
          {totalTrendExp + totalTrendInc === 0 ? <p className="small muted">{t.common.notEnoughData}</p> : (
            <BarChart labels={months.map((m) => formatDateKey(`${m}-01`, s.locale, { month: 'short' }))}
              series={[{ key: 'inc', label: 'Einnahmen', className: 'bar-income', values: trend.map((x) => x.income) }, { key: 'exp', label: 'Ausgaben', className: 'bar-expense', values: trend.map((x) => x.expense) }]}
              format={(v) => fmt(v)}
              summary={`Im dargestellten Zeitraum ${fmt(totalTrendInc)} Einnahmen und ${fmt(totalTrendExp)} Ausgaben (nur erfasste Buchungen, ohne Planwerte).`} />
          )}
        </section>
      </div>

      {mode === 'month' && (
        <section className="card" aria-labelledby="f-bud">
          <div className="card-head"><h2 id="f-bud">Budgets</h2><Link to="/finance/budgets" className="btn btn-sm btn-ghost">Verwalten</Link></div>
          {usage.length === 0 ? <p className="small muted">Für diesen Monat sind keine Budgets festgelegt.</p> : <BudgetBars usage={usage} cats={cats} />}
        </section>
      )}
      </div>
    </div>
  );
}

function BudgetBars({ usage, cats }: { usage: ReturnType<typeof budgetUsage>; cats: FinanceCategory[] }) {
  const s = useSettings();
  return (
    <ul className="list stack">
      {usage.sort((a, b) => Number(a.budget.categoryId !== null) - Number(b.budget.categoryId !== null)).map((u) => (
        <li key={u.budget.id} className="stack-sm">
          <div className="row small">
            <span style={{ fontWeight: u.budget.categoryId ? 500 : 650 }}>{u.budget.categoryId ? catName(cats, u.budget.categoryId) : 'Gesamtbudget'}</span>
            {u.status === 'over' && <span className="badge badge-error">Überschritten</span>}
            {u.status === 'warn' && <span className="badge badge-warning">Ab {u.budget.warnAt} %</span>}
            <span className="spacer" />
            <span className="num"><Money>{formatMoney(u.spentMinor, u.budget.currency, s.locale)}</Money> von <Money>{formatMoney(u.budget.amountMinor, u.budget.currency, s.locale)}</Money>{u.percent !== null ? ` · ${u.percent} %` : ''}</span>
          </div>
          <ProgressBar value={u.spentMinor} max={u.budget.amountMinor} state={u.status} label={`${u.budget.categoryId ? catName(cats, u.budget.categoryId) : 'Gesamtbudget'}: ${u.percent ?? '–'} % genutzt`} />
          <span className="xs muted">{u.remainingMinor >= 0 ? <>Noch <Money>{formatMoney(u.remainingMinor, u.budget.currency, s.locale)}</Money> übrig</> : <><Money>{formatMoney(-u.remainingMinor, u.budget.currency, s.locale)}</Money> über dem Budget</>}{u.budget.amountMinor === 0 ? ' (Budget ist 0)' : ''}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

function Transactions() {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const openTx = params.get('tx');
  const [mode, setMode] = useState<'month' | 'year' | 'all'>('month');
  const [anchor, setAnchor] = useState(monthKey(today));
  const [type, setType] = useState<'all' | TxType>('all');
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const cats = useCategories();
  const from = mode === 'month' ? `${anchor}-01` : mode === 'year' ? `${anchor.slice(0, 4)}-01-01` : '0000-01-01';
  const to = mode === 'month' ? endOfMonth(`${anchor}-01`) : mode === 'year' ? `${anchor.slice(0, 4)}-12-31` : '9999-12-31';
  const txs = useLiveQuery(() => db.transactions.where('date').between(from, to, true, true).reverse().sortBy('date'), [from, to]);
  const filtered = useMemo(() => (txs ?? []).filter((x) => (type === 'all' || x.type === type) && (!cat || (cat === '__none' ? !x.categoryId : x.categoryId === cat)) && (!q || `${x.title} ${x.notes ?? ''} ${x.paymentMethod ?? ''}`.toLowerCase().includes(q.toLowerCase()))), [txs, type, cat, q]);
  const totals = totalsByCurrency(filtered);
  const groups = useMemo(() => {
    const m = new Map<string, typeof filtered>();
    for (const x of filtered) m.set(x.date, [...(m.get(x.date) ?? []), x]);
    return [...m.entries()];
  }, [filtered]);
  const period = usePeriodSwipe<HTMLDivElement>({ enabled: mode !== 'all', onPrev: () => setAnchor((a) => addMonthKey(a, mode === 'month' ? -1 : -12)), onNext: () => setAnchor((a) => addMonthKey(a, mode === 'month' ? 1 : 12)) });
  const setTx = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set('tx', id);
    else n.delete('tx');
    setParams(n);
  };

  return (
    <div className="stack">
      <div className="row-wrap">
        <Segmented label="Zeitraum" value={mode} onChange={setMode} options={[{ value: 'month', label: 'Monat' }, { value: 'year', label: 'Jahr' }, { value: 'all', label: 'Alle' }]} />
        {mode !== 'all' && <>
          <button className="icon-btn" aria-label="Zurück" onClick={() => period.go(-1)}><ChevronLeft size={18} /></button>
          <span aria-live="polite" style={{ minWidth: 130, textAlign: 'center', fontWeight: 600 }}>{mode === 'month' ? formatDateKey(`${anchor}-01`, s.locale, { month: 'long', year: 'numeric' }) : anchor.slice(0, 4)}</span>
          <button className="icon-btn" aria-label="Weiter" onClick={() => period.go(1)}><ChevronRight size={18} /></button>
        </>}
        <span className="spacer" />
        <button className="btn" onClick={() => setExportOpen(true)} disabled={!filtered.length}><Download size={15} /> CSV</button>
      </div>
      <div className="row-wrap">
        <input className="input" type="search" style={{ flex: '2 1 200px' }} placeholder="Suchen …" aria-label="Buchungen durchsuchen" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" style={{ flex: '1 1 130px' }} aria-label="Art" value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="all">Alle Arten</option><option value="income">Einnahmen</option><option value="expense">Ausgaben</option></select>
        <select className="select" style={{ flex: '1 1 160px' }} aria-label="Kategorie" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Alle Kategorien</option><option value="__none">Ohne Kategorie</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </div>
      {totals.length > 0 && <p className="small muted num">{totals.map((x) => <span key={x.currency} style={{ marginRight: 16 }}>{x.currency}: <Money>+{formatMoney(x.income, x.currency, s.locale)}</Money> / <Money>−{formatMoney(x.expense, x.currency, s.locale)}</Money></span>)} · {filtered.length} Buchungen</p>}
      <div ref={period.ref} className={PERIOD_SWIPE_CLASS} {...period.handlers}>
      {txs === undefined ? null : filtered.length === 0 ? (
        <div className="card"><EmptyState icon={<Wallet size={20} />} title={q || cat || type !== 'all' ? 'Keine passenden Buchungen' : 'Keine Buchungen in diesem Zeitraum'}>Erfasse Einnahmen und Ausgaben manuell — Beträge werden exakt in Cent gespeichert.</EmptyState></div>
      ) : (
        <div className="stack">
          {groups.map(([date, items]) => (
            <div key={date}>
              <div className="group-label">{formatDateKey(date, s.locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
              <ul className="list card card-flush">
                {items.map((x) => (
                  <li key={x.id} className="list-row clickable">
                    <button type="button" className="row-button" onClick={() => setTx(x.id)}>
                      <span className="row-title">{x.title}</span>
                      <span className="row-meta"><span>{catName(cats, x.categoryId)}</span>{x.paymentMethod && <span>{x.paymentMethod}</span>}{x.recurringId && <span><Repeat size={11} style={{ display: 'inline' }} /> wiederkehrend</span>}</span>
                    </button>
                    <span className={`num money ${x.type === 'income' ? 'amount-in' : ''}`} style={{ fontWeight: 600 }}>{x.type === 'income' ? '+' : '−'}{formatMoney(x.amountMinor, x.currency, s.locale)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      </div>
      <TxEditor open={!!openTx} txId={openTx} onClose={() => setTx(null)} />
      <Dialog open={exportOpen} onClose={() => setExportOpen(false)} title="Buchungen als CSV exportieren" footer={<button className="btn" onClick={() => setExportOpen(false)}>{t.common.close}</button>}>
        <p className="small muted">Exportiert die {filtered.length} aktuell gefilterten Buchungen. Spalten: date (JJJJ-MM-TT), type, title, category, amount, currency, payment_method, notes, recurring, id. Texte, die mit =, +, − oder @ beginnen, werden gegen Formel-Ausführung geschützt.</p>
        <div className="stack-sm">
          <button className="btn btn-lg" onClick={() => { downloadFile(`aline-buchungen-${from}-${to}.csv`.replace(/0000-01-01-9999-12-31/, 'alle'), transactionsCsv(filtered, cats, { german: true }), 'text/csv;charset=utf-8'); toast('CSV-Datei erstellt'); setExportOpen(false); }}>Für deutsches Excel/LibreOffice (Semikolon, Dezimalkomma)</button>
          <button className="btn btn-lg" onClick={() => { downloadFile(`aline-buchungen-${from}-${to}.csv`.replace(/0000-01-01-9999-12-31/, 'alle'), transactionsCsv(filtered, cats, { german: false }), 'text/csv;charset=utf-8'); toast('CSV-Datei erstellt'); setExportOpen(false); }}>International (Komma, Dezimalpunkt)</button>
        </div>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Recurring & subscriptions
// ---------------------------------------------------------------------------

function RecurringView() {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const confirm = useConfirm();
  const recurring = useLiveQuery(() => db.recurring.toArray(), []);
  const planned = useLiveQuery(() => db.planned.toArray(), []) ?? [];
  const cats = useCategories();
  const [editing, setEditing] = useState<RecurringTransaction | 'new' | null>(null);
  const [adjust, setAdjust] = useState<PlannedOccurrence | null>(null);
  const byId = new Map((recurring ?? []).map((r) => [r.id, r]));
  const awaiting = planned.filter((p) => p.status === 'planned' && p.dueDate <= today).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  const upcoming = plannedInRange(planned, addDays(today, 1), addDays(today, 45));
  const skipped = planned.filter((p) => p.status === 'skipped' && p.dueDate >= addDays(today, -30));
  const subs = (recurring ?? []).filter((r) => r.isSubscription && r.active && r.type === 'expense');
  const fmt = (v: number, c: string) => formatMoney(v, c, s.locale);
  const nextFor = (r: RecurringTransaction) => planned.filter((p) => p.recurringId === r.id && p.status === 'planned' && p.dueDate >= today).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0]?.dueDate ?? nextOccurrence(r.rule, r.anchorDate, today, true);
  const subTotals = new Map<string, { m: number; y: number }>();
  for (const r of subs) {
    const e = recurringEstimates(r);
    const cur = subTotals.get(r.currency) ?? { m: 0, y: 0 };
    subTotals.set(r.currency, { m: cur.m + e.monthlyMinor, y: cur.y + e.yearlyMinor });
  }

  const occRow = (p: PlannedOccurrence, past: boolean) => {
    const r = byId.get(p.recurringId);
    return (
      <li key={p.id} className="list-row" style={{ flexWrap: 'wrap' }}>
        <div className="row-main">
          <span className="row-title">{r?.title ?? 'Gelöschte Vorlage'}</span>
          <span className="row-meta"><span className={past ? 'overdue' : ''}>{formatDateKey(p.dueDate, s.locale, { weekday: 'short', day: 'numeric', month: 'short' })}{p.dueDate !== p.scheduledDate ? ` (verschoben von ${formatDateKey(p.scheduledDate, s.locale, { day: 'numeric', month: 'short' })})` : ''}</span>{r && <span>{r.type === 'income' ? 'Einnahme' : 'Ausgabe'}</span>}</span>
        </div>
        <span className="num money" style={{ fontWeight: 600 }}>{fmt(p.amountMinor, p.currency)}</span>
        {p.status === 'planned' && <>
          <button className="btn btn-sm" onClick={async () => { await confirmPlanned(p.id); toast('Als Buchung bestätigt'); }}>Bestätigen</button>
          <Menu size="sm" label="Weitere Aktionen" items={[
            { label: 'Betrag/Datum ändern …', onSelect: () => setAdjust(p) },
            { label: 'Diesmal überspringen', onSelect: async () => { await skipPlanned(p.id); toast('Übersprungen', { undo: () => unskipPlanned(p.id) }); } },
          ]} />
        </>}
        {p.status === 'skipped' && <button className="btn btn-sm btn-ghost" onClick={() => unskipPlanned(p.id)}>Wieder einplanen</button>}
      </li>
    );
  };

  return (
    <div className="stack-lg">
      <Callout kind="info">Wiederkehrende Zahlungen erzeugen <strong>geplante</strong> Posten. Erst wenn du sie bestätigst, entsteht eine echte Buchung — so bleiben Plan und Ist getrennt. Automatisches Buchen kannst du pro Vorlage einschalten.</Callout>
      {awaiting.length > 0 && <section aria-labelledby="rc-await"><h2 id="rc-await" className="group-label overdue">Warten auf Bestätigung · {awaiting.length}</h2><ul className="list card card-flush">{awaiting.map((p) => occRow(p, true))}</ul></section>}
      <section aria-labelledby="rc-up"><h2 id="rc-up" className="group-label">Demnächst (45 Tage)</h2>{upcoming.length ? <ul className="list card card-flush">{upcoming.map((p) => occRow(p, false))}</ul> : <p className="small muted">Keine geplanten Zahlungen.</p>}</section>
      {skipped.length > 0 && <details className="disclosure"><summary>Übersprungen ({skipped.length})</summary><div className="disclosure-body"><ul className="list card card-flush">{skipped.map((p) => occRow(p, false))}</ul></div></details>}

      <section aria-labelledby="rc-subs" className="card">
        <div className="card-head"><h2 id="rc-subs">Abos</h2></div>
        {subs.length === 0 ? <p className="small muted">Markiere eine wiederkehrende Ausgabe als Abo, um sie hier zu sehen.</p> : (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table className="data">
                <thead><tr><th>Abo</th><th>Nächste Zahlung</th><th>Rhythmus</th><th className="num">Betrag</th><th className="num">≈ pro Monat</th><th className="num">≈ pro Jahr</th></tr></thead>
                <tbody>{subs.map((r) => { const e = recurringEstimates(r); const n = nextFor(r); return <tr key={r.id}><td>{r.title}{r.cancelReminderDays ? <span className="badge" style={{ marginLeft: 6 }}>Kündigungshinweis {r.cancelReminderDays} T.</span> : null}</td><td>{n ? formatDateKey(n, s.locale) : '–'}</td><td>{describeRule(r.rule, s.locale)}</td><td className="num money">{fmt(r.amountMinor, r.currency)}</td><td className="num money">{fmt(e.monthlyMinor, r.currency)}</td><td className="num money">{fmt(e.yearlyMinor, r.currency)}</td></tr>; })}</tbody>
              </table>
            </div>
            <p className="small" style={{ marginTop: 10 }}>{[...subTotals.entries()].map(([c, v]) => <span key={c} style={{ marginRight: 16 }}>Summe {c}: ≈ <Money>{fmt(v.m, c)}</Money>/Monat · ≈ <Money>{fmt(v.y, c)}</Money>/Jahr</span>)}</p>
            <p className="xs muted">Schätzung: Monatswert = Betrag × Zahlungen pro Jahr ÷ 12 (wöchentlich mit 52 Wochen). Tatsächliche Abbuchungen können abweichen.</p>
          </>
        )}
      </section>

      <section aria-labelledby="rc-tpl">
        <div className="section-head"><h2 id="rc-tpl">Vorlagen</h2><button className="btn btn-sm" onClick={() => setEditing('new')}><Plus size={14} /> Wiederkehrende Zahlung</button></div>
        {recurring === undefined ? null : recurring.length === 0 ? <div className="card"><EmptyState icon={<Repeat size={20} />} title="Keine wiederkehrenden Zahlungen" action={<button className="btn" onClick={() => setEditing('new')}><Plus size={16} /> Anlegen</button>}>Gehalt, Miete, Versicherungen oder Abos — einmal anlegen, jeden Termin bestätigen.</EmptyState></div> : (
          <ul className="list card card-flush">
            {recurring.map((r) => (
              <li key={r.id} className="list-row">
                <button type="button" className="row-button" onClick={() => setEditing(r)}>
                  <span className="row-title">{r.title}{!r.active && <span className="badge" style={{ marginLeft: 6 }}>Pausiert</span>}{r.isSubscription && <span className="badge badge-accent" style={{ marginLeft: 6 }}>Abo</span>}{r.autoPost && <span className="badge" style={{ marginLeft: 6 }}>Automatisch buchen</span>}</span>
                  <span className="row-meta"><span>{describeRule(r.rule, s.locale)}</span><span>{catName(cats, r.categoryId)}</span>{r.active && nextFor(r) && <span>Nächste: {formatDateKey(nextFor(r)!, s.locale)}</span>}</span>
                </button>
                <span className={`num money ${r.type === 'income' ? 'amount-in' : ''}`} style={{ fontWeight: 600 }}>{r.type === 'income' ? '+' : '−'}{fmt(r.amountMinor, r.currency)}</span>
                <Menu size="sm" label={`Aktionen für ${r.title}`} items={[
                  { label: t.common.edit, onSelect: () => setEditing(r) },
                  { label: r.active ? 'Pausieren' : 'Fortsetzen', onSelect: () => updateRecurring(r.id, { active: !r.active }, today) },
                  { label: `${t.common.delete} …`, danger: true, onSelect: async () => { if (await confirm({ title: `„${r.title}“ löschen?`, body: 'Noch nicht bestätigte geplante Posten werden entfernt. Bereits bestätigte Buchungen bleiben erhalten.', confirmLabel: 'Löschen', danger: true })) await deleteRecurring(r.id); } },
                ]} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {editing && <RecurringEditor tpl={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {adjust && <AdjustPlanned occ={adjust} onClose={() => setAdjust(null)} />}
    </div>
  );
}

function AdjustPlanned({ occ, onClose }: { occ: PlannedOccurrence; onClose: () => void }) {
  const s = useSettings();
  const [amount, setAmount] = useState<number | null>(occ.amountMinor);
  const [date, setDate] = useState(occ.dueDate);
  return (
    <Dialog open onClose={onClose} title="Geplante Zahlung anpassen" footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" disabled={!amount || amount <= 0} onClick={async () => { await reschedulePlanned(occ.id, date, amount ?? undefined); onClose(); }}>{t.common.save}</button></>}>
      <p className="small muted">Ändert nur diesen Termin. Die Vorlage bleibt unverändert.</p>
      <div className="form-grid">
        <div className="field"><label htmlFor="ap-a">Betrag</label><MoneyInput id="ap-a" value={amount} currency={occ.currency} locale={s.locale} onChange={(v) => setAmount(v)} /></div>
        <div className="field"><label htmlFor="ap-d">Fällig am</label><input id="ap-d" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
      </div>
    </Dialog>
  );
}

function RecurringEditor({ tpl, onClose }: { tpl: RecurringTransaction | null; onClose: () => void }) {
  const s = useSettings();
  const today = useToday();
  const cats = useCategories();
  const [type, setType] = useState<TxType>(tpl?.type ?? 'expense');
  const [title, setTitle] = useState(tpl?.title ?? '');
  const [amount, setAmount] = useState<number | null>(tpl?.amountMinor ?? null);
  const [currency, setCurrency] = useState(tpl?.currency ?? s.currency);
  const [categoryId, setCategoryId] = useState(tpl?.categoryId ?? '');
  const [rule, setRule] = useState<RecurrenceRule>(tpl?.rule ?? { freq: 'monthly', interval: 1 });
  const [anchor, setAnchor] = useState(tpl?.anchorDate ?? today);
  const [isSub, setIsSub] = useState(tpl?.isSubscription ?? false);
  const [autoPost, setAutoPost] = useState(tpl?.autoPost ?? false);
  const [cancelDays, setCancelDays] = useState<number>(tpl?.cancelReminderDays ?? 0);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!title.trim()) return setErr('Bitte eine Bezeichnung eingeben.');
    if (!amount || amount <= 0) return setErr('Bitte einen Betrag größer 0 eingeben.');
    const input = { type, title: title.trim(), amountMinor: amount, currency, categoryId: categoryId || null, rule, anchorDate: anchor, isSubscription: isSub && type === 'expense', autoPost, cancelReminderDays: isSub && cancelDays > 0 ? cancelDays : undefined };
    try {
      if (tpl) await updateRecurring(tpl.id, input, today);
      else await createRecurring(input, today);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Dialog open onClose={onClose} title={tpl ? 'Wiederkehrende Zahlung bearbeiten' : 'Neue wiederkehrende Zahlung'} size="wide" fullOnMobile initialFocus="#rc-title" footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-primary" onClick={save}>{t.common.save}</button></>}>
      {err && <div className="callout error" role="alert">{err}</div>}
      {tpl && <Callout>Änderungen gelten für noch nicht bestätigte zukünftige Termine. Bestätigte Buchungen bleiben unverändert.</Callout>}
      <div className="segmented" role="group" aria-label="Art"><button type="button" aria-pressed={type === 'expense'} onClick={() => setType('expense')}>{t.txType.expense}</button><button type="button" aria-pressed={type === 'income'} onClick={() => setType('income')}>{t.txType.income}</button></div>
      <div className="form-grid">
        <div className="field full"><label htmlFor="rc-title">Bezeichnung</label><input id="rc-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Miete, Gehalt, Streaming" /></div>
        <div className="field"><label htmlFor="rc-amt">Betrag</label><MoneyInput id="rc-amt" value={amount} currency={currency} locale={s.locale} onChange={(v) => setAmount(v)} /></div>
        <div className="field"><label htmlFor="rc-cur">Währung</label><select id="rc-cur" className="select" value={currency} onChange={(e) => { setCurrency(e.target.value); setAmount(null); }}>{SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
        <div className="field"><label htmlFor="rc-cat">Kategorie</label><select id="rc-cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Ohne Kategorie</option>{cats.filter((c) => c.kind === type).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="field"><label htmlFor="rc-anchor">Erste Zahlung am</label><input id="rc-anchor" type="date" className="input" value={anchor} onChange={(e) => setAnchor(e.target.value)} /></div>
      </div>
      <div className="field"><span className="label">Rhythmus</span><RecurrenceEditor value={rule} onChange={setRule} locale={s.locale} idPrefix="rc" /></div>
      <label className="check"><input type="checkbox" checked={autoPost} onChange={(e) => setAutoPost(e.target.checked)} /> Am Fälligkeitstag automatisch als Buchung erfassen (sonst Bestätigung nötig)</label>
      {type === 'expense' && <label className="check"><input type="checkbox" checked={isSub} onChange={(e) => setIsSub(e.target.checked)} /> Ist ein Abo (in der Abo-Übersicht anzeigen)</label>}
      {isSub && type === 'expense' && <div className="row"><label htmlFor="rc-cancel" className="small">Kündigungshinweis</label><input id="rc-cancel" type="number" min={0} max={90} className="input num" style={{ width: 80 }} value={cancelDays} onChange={(e) => setCancelDays(Number(e.target.value) || 0)} /><span className="small">Tage vor der nächsten Zahlung (0 = aus)</span></div>}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

function Budgets() {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const [month, setMonth] = useState(monthKey(today));
  const budgets = useLiveQuery(() => db.budgets.where('month').equals(month).toArray(), [month]) ?? [];
  const txs = useLiveQuery(() => db.transactions.where('date').between(`${month}-01`, endOfMonth(`${month}-01`), true, true).toArray(), [month]) ?? [];
  const cats = useCategories().filter((c) => c.kind === 'expense');
  const [editing, setEditing] = useState<{ categoryId: string | null } | null>(null);
  const usage = budgetUsage(budgets, txs, month);
  const has = (cid: string | null) => budgets.some((b) => b.categoryId === cid && b.currency === s.currency);
  const period = usePeriodSwipe<HTMLElement>({ onPrev: () => setMonth((m) => addMonthKey(m, -1)), onNext: () => setMonth((m) => addMonthKey(m, 1)) });
  return (
    <div className="stack-lg">
      <div className="row-wrap">
        <button className="icon-btn" aria-label="Vorheriger Monat" onClick={() => period.go(-1)}><ChevronLeft size={18} /></button>
        <h2 aria-live="polite" style={{ minWidth: 160, textAlign: 'center' }}>{formatDateKey(`${month}-01`, s.locale, { month: 'long', year: 'numeric' })}</h2>
        <button className="icon-btn" aria-label="Nächster Monat" onClick={() => period.go(1)}><ChevronRight size={18} /></button>
        <span className="spacer" />
        {budgets.length === 0 && <button className="btn" onClick={async () => { const n = await carryBudgets(month); toast(n ? `${n} Budgets aus dem Vormonat übernommen` : 'Im Vormonat gibt es keine Budgets'); }}>Aus Vormonat übernehmen</button>}
      </div>
      <label className="check small"><input type="checkbox" checked={s.budgetAutoCarry} onChange={(e) => updateSettings({ budgetAutoCarry: e.target.checked })} /> Budgets automatisch in neue Monate übernehmen (wenn dort noch keine festgelegt sind)</label>
      <section ref={period.ref} className={`card ${PERIOD_SWIPE_CLASS}`} {...period.handlers}>
        {usage.length === 0 ? <p className="small muted">Noch keine Budgets für diesen Monat. Die Ausgaben werden immer direkt aus deinen Buchungen berechnet; das Gesamtbudget zählt alle Ausgaben — nicht die Summe der Kategorienbudgets.</p> : <BudgetBars usage={usage} cats={cats} />}
      </section>
      <section>
        <h2 className="group-label">Budgets festlegen ({s.currency})</h2>
        <ul className="list card card-flush">
          {[{ id: null as string | null, name: 'Gesamtbudget' }, ...cats.filter((c) => !c.archived)].map((c) => {
            const b = budgets.find((x) => x.categoryId === c.id && x.currency === s.currency);
            return (
              <li key={c.id ?? 'overall'} className="list-row">
                <span style={{ flex: 1, fontWeight: c.id ? 500 : 650 }}>{c.name}</span>
                <span className="num money muted">{b ? formatMoney(b.amountMinor, b.currency, s.locale) : '–'}</span>
                <button className="btn btn-sm" onClick={() => setEditing({ categoryId: c.id })}>{has(c.id) ? t.common.edit : 'Festlegen'}</button>
              </li>
            );
          })}
        </ul>
      </section>
      {editing && <BudgetDialog month={month} categoryId={editing.categoryId} existing={budgets.find((b) => b.categoryId === editing.categoryId && b.currency === s.currency)} name={editing.categoryId ? catName(cats, editing.categoryId) : 'Gesamtbudget'} onClose={() => setEditing(null)} />}
    </div>
  );
}

function BudgetDialog({ month, categoryId, existing, name, onClose }: { month: MonthKey; categoryId: string | null; existing?: { amountMinor: number; warnAt: number }; name: string; onClose: () => void }) {
  const s = useSettings();
  const [amount, setAmount] = useState<number | null>(existing?.amountMinor ?? null);
  const [warnAt, setWarnAt] = useState(existing?.warnAt ?? 80);
  return (
    <Dialog open onClose={onClose} title={`Budget: ${name}`} footer={<>
      {existing && <button className="btn btn-danger" onClick={async () => { await setBudget(month, categoryId, s.currency, null); onClose(); }}>Entfernen</button>}
      <span className="spacer" />
      <button className="btn" onClick={onClose}>{t.common.cancel}</button>
      <button className="btn btn-primary" disabled={amount === null || amount < 0} onClick={async () => { await setBudget(month, categoryId, s.currency, amount ?? 0, warnAt); onClose(); }}>{t.common.save}</button>
    </>}>
      <div className="field"><label htmlFor="bd-a">Betrag pro Monat</label><MoneyInput id="bd-a" value={amount} currency={s.currency} locale={s.locale} onChange={(v) => setAmount(v)} /></div>
      <div className="field"><label htmlFor="bd-w">Warnung ab (%)</label><input id="bd-w" type="number" min={1} max={100} className="input num" value={warnAt} onChange={(e) => setWarnAt(Math.min(100, Math.max(1, Number(e.target.value) || 80)))} /></div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

function Categories() {
  const cats = useCategories();
  const toast = useToast();
  const [creating, setCreating] = useState<TxType | null>(null);
  const [renaming, setRenaming] = useState<FinanceCategory | null>(null);
  const [deleting, setDeleting] = useState<FinanceCategory | null>(null);
  const move = async (list: FinanceCategory[], i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    await updateCategory(list[i]!.id, { order: list[j]!.order });
    await updateCategory(list[j]!.id, { order: list[i]!.order === list[j]!.order ? list[i]!.order + dir : list[i]!.order });
  };
  return (
    <div className="grid-2">
      {(['expense', 'income'] as TxType[]).map((kind) => {
        const list = cats.filter((c) => c.kind === kind);
        return (
          <section key={kind}>
            <div className="section-head"><h2>{kind === 'expense' ? 'Ausgabekategorien' : 'Einnahmekategorien'}</h2><button className="btn btn-sm" onClick={() => setCreating(kind)}><Plus size={14} /> Kategorie</button></div>
            <ul className="list card card-flush">
              {list.length === 0 && <li className="empty-inline">Keine Kategorien.</li>}
              {list.map((c, i) => (
                <li key={c.id} className="list-row">
                  <span style={{ flex: 1, color: c.archived ? 'var(--text-tertiary)' : undefined }}>{c.name}{c.archived && <span className="badge" style={{ marginLeft: 6 }}>{t.common.archived}</span>}</span>
                  <Menu size="sm" label={`Aktionen für ${c.name}`} items={[
                    { label: t.common.rename, onSelect: () => setRenaming(c) },
                    { label: t.common.moveUp, disabled: i === 0, onSelect: () => move(list, i, -1) },
                    { label: t.common.moveDown, disabled: i === list.length - 1, onSelect: () => move(list, i, 1) },
                    { label: c.archived ? t.common.unarchive : t.common.archive, onSelect: () => updateCategory(c.id, { archived: !c.archived }) },
                    { separator: true },
                    { label: `${t.common.delete} …`, danger: true, onSelect: () => setDeleting(c) },
                  ]} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <PromptDialog open={!!creating} title="Neue Kategorie" label={t.common.name} confirmLabel={t.common.create} onClose={() => setCreating(null)} onSubmit={async (n) => { await createCategory(n, creating!); }} />
      <PromptDialog open={!!renaming} title="Kategorie umbenennen" label={t.common.name} initial={renaming?.name} onClose={() => setRenaming(null)} onSubmit={(n) => updateCategory(renaming!.id, { name: n })} />
      {deleting && <DeleteCategory cat={deleting} cats={cats} onClose={() => setDeleting(null)} onDone={() => toast('Kategorie gelöscht')} />}
    </div>
  );
}

function DeleteCategory({ cat, cats, onClose, onDone }: { cat: FinanceCategory; cats: FinanceCategory[]; onClose: () => void; onDone: () => void }) {
  const count = useLiveQuery(() => db.transactions.where('categoryId').equals(cat.id).count(), [cat.id]) ?? 0;
  const [target, setTarget] = useState('');
  return (
    <Dialog open onClose={onClose} title={`Kategorie „${cat.name}“ löschen`} footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-danger-solid" onClick={async () => { await deleteCategory(cat.id, target || null); onClose(); onDone(); }}>Löschen</button></>}>
      <p className="muted">{count} Buchung{count === 1 ? '' : 'en'} verwenden diese Kategorie. Buchungen werden nie gelöscht — wähle, wohin sie verschoben werden. Budgets dieser Kategorie werden entfernt.</p>
      <div className="field"><label htmlFor="dc-t">Buchungen verschieben nach</label>
        <select id="dc-t" className="select" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Ohne Kategorie</option>{cats.filter((c) => c.id !== cat.id && c.kind === cat.kind).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </div>
    </Dialog>
  );
}
