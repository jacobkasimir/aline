import { haptic } from '../../app/haptics';
/**
 * Habit card in the style of the Habo habit tracker (concept, not code): a header with the
 * streak and a week or month calendar. Days are recorded directly in the calendar:
 *
 *   tap         → quick action: check / clear (yes/no habits), add one step (quantity habits)
 *   long press  → state menu: clear · done · add value · in progress · missed · skip · comment
 *   (Settings → "Ein Tipp hakt ab" swaps tap and long press.)
 *
 * Right-click and the context-menu key also open the menu; Enter/Space perform the tap action.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarDays, CalendarRange, Check, ChevronLeft, ChevronRight, Eraser, Flame, Hourglass, MessageSquare, Plus, SkipForward, X } from 'lucide-react';
import type { Habit, HabitLog } from '../../db/types';
import { computeStats, dayState, indexLogs, logId, metricProgress, primaryMetric, versionAt, type DayState } from '../../domain/habits';
import { addDays, addMonthKey, endOfMonth, formatDateKey, monthKey, startOfWeek, weekdayNames, type DateKey } from '../../domain/dates';
import { clearDay, incrementMetric, setDayStatus, setLogNote, type DayStatus } from '../../db/services/habits';
import { useSettings } from '../../app/context';
import { HabitIcon } from '../../ui/HabitIcon';
import { Menu } from '../../ui/Menu';
import { Dialog } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { PERIOD_SWIPE_CLASS, useLongPress, usePeriodSwipe, withViewTransition } from '../../ui/gestures';
import { saveErrorMessage } from '../../app/saveErrors';

type View = 'week' | 'month';
type Cell = 'done' | 'failed' | 'skipped' | 'progress' | 'inProgress' | 'missed' | 'empty' | 'off' | 'future';

const VIEW_KEY = 'aline.habitViews';
function loadViews(): Record<string, View> {
  try {
    return JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Record<string, View>;
  } catch {
    return {};
  }
}
function saveView(id: string, v: View) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ ...loadViews(), [id]: v }));
  } catch { /* per-viewer convenience only */ }
}

function cellKind(st: DayState, log: HabitLog | undefined, ratio: number | null): Cell {
  switch (st) {
    case 'done': return 'done';
    case 'failed': return 'failed';
    case 'skipped': return 'skipped';
    case 'future': return 'future';
    case 'partial': return log?.outcome === 'inProgress' ? 'inProgress' : ratio !== null && ratio > 0 ? 'progress' : 'inProgress';
    case 'missed': return ratio !== null && ratio > 0 ? 'progress' : log?.outcome === 'inProgress' ? 'inProgress' : 'missed';
    case 'paused': case 'inactive': case 'unscheduled': case 'none': return 'off';
    default: return 'empty';
  }
}

const CELL_LABEL: Record<Cell, string> = { done: 'Geschafft', failed: 'Nicht geschafft', skipped: 'Übersprungen', progress: 'Teilweise', inProgress: 'In Arbeit', missed: 'Kein Eintrag (verpasst)', empty: 'Offen', off: 'Nicht geplant', future: 'Zukünftig' };

/** Reward / sanction messages from the habit loop, for today only (as in Habo). */
export function loopFeedback(habit: Habit, status: DayStatus | null, date: DateKey, today: DateKey, toast: (m: string) => void) {
  if (date !== today || !habit.loop) return;
  if (status === 'done' && habit.loop.showReward && habit.loop.reward?.trim()) toast(`Belohnung: ${habit.loop.reward.trim()}`);
  if (status === 'failed' && habit.loop.showSanction && habit.loop.sanction?.trim()) toast(`Konsequenz: ${habit.loop.sanction.trim()}`);
}

interface MenuState { date: DateKey; x: number; y: number }

export function HabitCard({ habit, logs, today, onEditValues, onEdit }: { habit: Habit; logs: HabitLog[]; today: DateKey; onEditValues: (date: DateKey) => void; onEdit: () => void }) {
  const s = useSettings();
  const toast = useToast();
  const navigate = useNavigate();
  const [view, setViewState] = useState<View>(() => loadViews()[habit.id] ?? 'week');
  const [anchor, setAnchor] = useState(today);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [comment, setComment] = useState<DateKey | null>(null);
  const idx = useMemo(() => indexLogs(logs), [logs]);
  const stats = useMemo(() => computeStats(habit, idx, today, s.weekStart), [habit, idx, today, s.weekStart]);
  const pm = primaryMetric(habit);

  const setView = (v: View) => {
    withViewTransition(() => setViewState(v));
    saveView(habit.id, v);
  };

  const days = useMemo(() => {
    if (view === 'week') {
      const ws = startOfWeek(anchor, s.weekStart);
      return Array.from({ length: 7 }, (_, i) => addDays(ws, i));
    }
    const first = `${monthKey(anchor)}-01`;
    const start = startOfWeek(first, s.weekStart);
    const end = addDays(startOfWeek(endOfMonth(anchor), s.weekStart), 6);
    const out: DateKey[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }, [view, anchor, s.weekStart]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast(saveErrorMessage(e), { kind: 'error' });
    }
  };

  const setStatus = (date: DateKey, st: DayStatus | null) =>
    run(async () => {
      // Fire within the user gesture (iOS only allows its haptic trick there), before saving.
      haptic(st === 'done' ? 'success' : st === 'failed' ? 'warning' : 'light');
      await setDayStatus(habit, date, st);
      loopFeedback(habit, st, date, today, toast);
    });

  /** The quick action (tap by default). */
  const quick = (date: DateKey) => {
    const log = idx.get(logId(habit.id, 'day', date));
    if (pm && pm.kind === 'number') return run(() => incrementMetric(habit.id, date, pm.id, pm.step ?? 1));
    if (pm && pm.kind === 'duration') return onEditValues(date);
    const done = habit.trackingType === 'binary' ? !!log?.completed : log?.outcome === 'done';
    return setStatus(date, done ? null : 'done');
  };

  const periodLabel = view === 'week'
    ? `${formatDateKey(days[0]!, s.locale, { day: 'numeric', month: 'short' })} – ${formatDateKey(days[6]!, s.locale, { day: 'numeric', month: 'short' })}`
    : formatDateKey(`${monthKey(anchor)}-01`, s.locale, { month: 'long', year: 'numeric' });
  const canForward = view === 'week' ? addDays(days[6]!, 1) <= today : `${addMonthKey(monthKey(anchor), 1)}-01` <= today;
  const step = (dir: 1 | -1) => setAnchor(view === 'week' ? addDays(anchor, 7 * dir) : `${addMonthKey(monthKey(anchor), dir)}-01`);
  // Swipe on the calendar = the ‹ › buttons (which play the same slide animation).
  const period = usePeriodSwipe<HTMLDivElement>({ onPrev: () => step(-1), onNext: () => step(1), canNext: canForward });
  // Long press on the header (touch) or the context-menu key opens the editor; right click stays native.
  const headPress = useLongPress(() => onEdit(), { contextMenu: false });
  const streakWarn = stats.graceActive;
  const names = weekdayNames(s.locale, s.weekStart, 'narrow');

  return (
    <article className="hcard" aria-labelledby={`hc-${habit.id}`}>
      <header className="hcard-head" {...headPress}>
        <HabitIcon name={habit.icon} color={habit.color} />
        <div className="hcard-title">
          <Link to={`/habits/${habit.id}`} id={`hc-${habit.id}`} className="hcard-name">{habit.name}</Link>
          {(habit.loop?.routine || habit.loop?.cue) && <span className="hcard-sub">{[habit.loop?.cue, habit.loop?.routine].filter(Boolean).join(' · ')}</span>}
        </div>
        {stats.currentStreak >= 2 && (
          <span className={`hcard-streak${streakWarn ? ' warn' : ''}`} title={streakWarn ? 'Serie läuft dank Zwei-Tage-Regel — der nächste Eintrag entscheidet' : `Serie: ${stats.currentStreak} ${stats.periodUnit === 'week' ? 'Wochen' : 'Tage'}`}>
            <Flame size={14} aria-hidden />{stats.currentStreak}<span className="sr-only"> {stats.periodUnit === 'week' ? 'Wochen' : 'Tage'} in Folge{streakWarn ? ', ein Aussetzer toleriert' : ''}</span>
          </span>
        )}
        <button type="button" className="icon-btn icon-btn-sm" aria-label={view === 'week' ? 'Monatsansicht' : 'Wochenansicht'} title={view === 'week' ? 'Monat anzeigen' : 'Woche anzeigen'} onClick={() => setView(view === 'week' ? 'month' : 'week')}>
          {view === 'week' ? <CalendarDays size={16} /> : <CalendarRange size={16} />}
        </button>
        <Menu size="sm" label={`Aktionen für ${habit.name}`} items={[
          { label: 'Bearbeiten …', onSelect: onEdit },
          { label: 'Statistik & Verlauf', onSelect: () => navigate(`/habits/${habit.id}`) },
        ]} />
      </header>

      <div className="hcard-nav">
        <button type="button" className="icon-btn icon-btn-sm" aria-label={view === 'week' ? 'Vorherige Woche' : 'Vorheriger Monat'} onClick={() => period.go(-1)}><ChevronLeft size={16} /></button>
        <span className="hcard-period" aria-live="polite">{periodLabel}</span>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={view === 'week' ? 'Nächste Woche' : 'Nächster Monat'} disabled={!canForward} onClick={() => period.go(1)}><ChevronRight size={16} /></button>
        {(view === 'week' ? !days.includes(today) : monthKey(anchor) !== monthKey(today)) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAnchor(today)}>{t.common.today}</button>}
      </div>

      <div ref={period.ref} className={`hcal hcal-${view} ${PERIOD_SWIPE_CLASS}`} role="grid" aria-label={`Kalender ${habit.name}, ${periodLabel}`} {...period.handlers}>
        <div className="hcal-row" role="row">{names.map((n, i) => <span key={i} className="hcal-head" role="columnheader">{n}</span>)}</div>
        {Array.from({ length: days.length / 7 }, (_, w) => (
          <div className="hcal-row" role="row" key={w}>
            {days.slice(w * 7, w * 7 + 7).map((d) => {
              const log = idx.get(logId(habit.id, 'day', d));
              const st = dayState(habit, d, log, today);
              const version = versionAt(habit, d < habit.startDate ? habit.startDate : d);
              const pp = pm ? metricProgress(habit, version, log).find((p) => p.metric.id === pm.id) : undefined;
              const ratio = pp?.target ? Math.min(1, pp.ratio) : null;
              // Quantity without a daily target: any amount counts as progress.
              const kind = cellKind(st, log, ratio ?? (pp && pp.value > 0 ? 0.5 : null));
              const outside = view === 'month' && monthKey(d) !== monthKey(anchor);
              return (
                <DayCell key={d} date={d} kind={kind} ratio={ratio} today={d === today} outside={outside} disabled={d > today || st === 'inactive'} note={!!log?.note}
                  label={`${formatDateKey(d, s.locale, { weekday: 'long', day: 'numeric', month: 'long' })}: ${CELL_LABEL[kind]}${pp && pp.value > 0 ? `, ${pp.value}${pm?.unit ? ` ${pm.unit}` : ''}${pp.target ? ` von ${pp.target}` : ''}` : ''}${log?.note ? ', mit Kommentar' : ''}`}
                  oneTap={s.habitOneTapCheck}
                  onQuick={() => quick(d)}
                  onMenu={(x, y) => setMenu({ date: d, x, y })} />
              );
            })}
          </div>
        ))}
      </div>

      {menu && (
        <DayMenu x={menu.x} y={menu.y} title={formatDateKey(menu.date, s.locale, { weekday: 'short', day: 'numeric', month: 'short' })} onClose={() => setMenu(null)} items={[
          { key: 'clear', label: 'Leeren', icon: <Eraser size={16} />, run: () => run(() => clearDay(habit.id, menu.date)) },
          { key: 'done', label: 'Geschafft', icon: <Check size={16} />, run: () => setStatus(menu.date, 'done') },
          ...(pm && pm.kind !== 'text' ? [{ key: 'value', label: pm.kind === 'duration' ? 'Dauer eintragen …' : `${pm.name} eintragen …`, icon: <Plus size={16} />, run: () => onEditValues(menu.date) }] : []),
          { key: 'inProgress', label: 'In Arbeit', icon: <Hourglass size={16} />, run: () => setStatus(menu.date, 'inProgress') },
          { key: 'failed', label: 'Nicht geschafft', icon: <X size={16} />, run: () => setStatus(menu.date, 'failed') },
          { key: 'skipped', label: 'Überspringen', icon: <SkipForward size={16} />, run: () => setStatus(menu.date, 'skipped') },
          { key: 'comment', label: 'Kommentar …', icon: <MessageSquare size={16} />, run: () => setComment(menu.date) },
        ]} />
      )}
      <CommentDialog date={comment} initial={comment ? idx.get(logId(habit.id, 'day', comment))?.note ?? '' : ''} locale={s.locale} habitName={habit.name}
        onClose={() => setComment(null)} onSave={(text) => comment && run(() => setLogNote(habit.id, comment, text))} />
    </article>
  );
}

function DayCell({ date, kind, ratio, today, outside, disabled, note, label, oneTap, onQuick, onMenu }: {
  date: DateKey; kind: Cell; ratio: number | null; today: boolean; outside: boolean; disabled: boolean; note: boolean; label: string; oneTap: boolean; onQuick: () => void; onMenu: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const longFired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);

  const openMenu = () => {
    const r = ref.current!.getBoundingClientRect();
    onMenu(r.left + r.width / 2, r.bottom);
  };
  const primary = () => (oneTap ? onQuick() : openMenu());
  const secondary = () => (oneTap ? openMenu() : onQuick());

  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };

  const icon = kind === 'done' ? <Check size={18} strokeWidth={2.6} /> : kind === 'failed' ? <X size={18} strokeWidth={2.6} /> : kind === 'skipped' ? <SkipForward size={16} /> : kind === 'inProgress' ? <Hourglass size={15} /> : null;
  return (
    <button ref={ref} type="button" role="gridcell" className="hcell" data-kind={kind} data-today={today || undefined} data-outside={outside || undefined} disabled={disabled}
      aria-label={label} aria-haspopup="menu" title={label}
      onPointerDown={(e) => {
        // Every new press starts fresh (also right-clicks, which never produce a click event).
        longFired.current = false;
        if (disabled || e.button !== 0) return;
        start.current = { x: e.clientX, y: e.clientY };
        timer.current = window.setTimeout(() => {
          longFired.current = true;
          timer.current = undefined;
          haptic('selection');
          secondary();
        }, 450);
      }}
      onPointerMove={(e) => {
        if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => {
        e.preventDefault();
        cancel();
        // On touch devices a long press may also raise contextmenu: the timer already handled it.
        if (!disabled && !longFired.current) openMenu();
      }}
      onClick={() => {
        if (longFired.current) {
          longFired.current = false;
          return;
        }
        primary();
      }}
      onKeyDown={(e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          openMenu();
        }
      }}>
      <span className="hcell-num">{Number(date.slice(8))}</span>
      {kind === 'progress' && ratio !== null ? (
        <svg className="hcell-ring" viewBox="0 0 36 36" aria-hidden>
          <circle cx="18" cy="18" r="15" />
          <circle cx="18" cy="18" r="15" strokeDasharray={`${Math.round(ratio * 94.2)} 94.2`} transform="rotate(-90 18 18)" />
          <text x="18" y="21.5" textAnchor="middle">{Math.round(ratio * 100)}</text>
        </svg>
      ) : icon && <span className="hcell-icon" aria-hidden>{icon}</span>}
      {note && <span className="hcell-note" aria-hidden />}
    </button>
  );
}

interface MenuItem { key: string; label: string; icon: React.ReactNode; run: () => unknown }

function DayMenu({ x, y, title, items, onClose }: { x: number; y: number; title: string; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y + 6 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(8, x - w / 2), window.innerWidth - w - 8);
    const top = y + 6 + h > window.innerHeight - 8 ? Math.max(8, y - h - 48) : y + 6;
    setPos({ left, top });
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y]);
  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onScroll = () => onClose();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const buttons = [...(ref.current?.querySelectorAll('button') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  return createPortal(
    <div ref={ref} className="day-menu" role="menu" aria-label={`Eintrag für ${title}`} style={pos} onKeyDown={move}>
      <div className="day-menu-title">{title}</div>
      {items.map((it) => (
        <button key={it.key} type="button" role="menuitem" className={`day-menu-item dm-${it.key}`} onClick={() => { onClose(); void it.run(); }}>
          <span className="day-menu-icon" aria-hidden>{it.icon}</span>{it.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

function CommentDialog({ date, initial, locale, habitName, onClose, onSave }: { date: DateKey | null; initial: string; locale: string; habitName: string; onClose: () => void; onSave: (text: string) => unknown }) {
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial), [initial, date]);
  if (!date) return null;
  return (
    <Dialog open onClose={onClose} title={`Kommentar · ${formatDateKey(date, locale, { weekday: 'short', day: 'numeric', month: 'short' })}`} initialFocus="textarea"
      footer={<><button type="button" className="btn" onClick={onClose}>{t.common.cancel}</button><button type="button" className="btn btn-primary" onClick={() => { onSave(v.trim()); onClose(); }}>Speichern</button></>}>
      <label htmlFor="hc-comment" className="sr-only">Kommentar zu {habitName}</label>
      <textarea id="hc-comment" className="input" rows={4} maxLength={400} value={v} onChange={(e) => setV(e.target.value)} placeholder="Wie lief es? Was hat geholfen?" />
      <p className="xs muted" style={{ marginTop: 6 }}>{v.length}/400 · Der Kommentar bleibt erhalten, auch wenn du den Tag leerst.</p>
    </Dialog>
  );
}
