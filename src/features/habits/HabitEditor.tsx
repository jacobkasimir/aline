import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import type { HabitLoop, Habit, HabitMetric, HabitSchedule, HabitVersion, TrackingType } from '../../db/types';
import { changeHabitConfig, createHabit, updateHabit } from '../../db/services/habits';
import { versionAt } from '../../domain/habits';
import { isoWeekdayNames } from '../../domain/dates';
import { uuid } from '../../domain/ids';
import { Dialog } from '../../ui/Dialog';
import { DurationInput, NumberInput } from '../../ui/inputs';
import { HABIT_COLORS, HABIT_ICONS, HabitIcon } from '../../ui/HabitIcon';
import { useSettings, useToday } from '../../app/context';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { groupPath } from './groups';

const TYPES: TrackingType[] = ['binary', 'numeric', 'duration', 'target'];
type SchedKind = HabitSchedule['kind'];

interface Draft {
  twoDayRule: boolean;
  loop: HabitLoop;
  name: string;
  description: string;
  groupId: string | null;
  icon: string;
  color?: string;
  startDate: string;
  endDate: string;
  preferredTime: string;
  trackingType: TrackingType;
  metrics: HabitMetric[];
  targets: Record<string, number>;
  completionMode: 'all' | 'any';
  schedKind: SchedKind;
  days: number[];
  n: number;
  times: number;
  weeklyAmount: number;
}

function primaryFor(type: TrackingType, existing?: HabitMetric): HabitMetric | null {
  if (type === 'binary') return null;
  const kind = type === 'duration' ? 'duration' : 'number';
  if (existing && existing.kind === kind) return existing;
  return { id: uuid(), name: type === 'duration' ? 'Dauer' : 'Menge', kind, unit: kind === 'number' ? '' : undefined, step: 1, countsForCompletion: true };
}

function fromHabit(h: Habit | undefined, today: string, groupId: string | null): Draft {
  const v = h ? versionAt(h, today < h.startDate ? h.startDate : today) : undefined;
  const s = v?.schedule ?? { kind: 'daily' };
  return {
    twoDayRule: h?.twoDayRule ?? false,
    loop: { ...(h?.loop ?? {}) },
    name: h?.name ?? '',
    description: h?.description ?? '',
    groupId: h?.groupId ?? groupId,
    icon: h?.icon ?? 'circle',
    color: h?.color,
    startDate: h?.startDate ?? today,
    endDate: h?.endDate ?? '',
    preferredTime: h?.preferredTime ?? '',
    trackingType: h?.trackingType ?? 'binary',
    metrics: h?.metrics ?? [],
    targets: { ...(v?.targets ?? {}) },
    completionMode: v?.completionMode ?? 'all',
    schedKind: s.kind,
    days: s.kind === 'weekdays' ? s.days : [0, 1, 2, 3, 4],
    n: s.kind === 'everyN' ? s.n : 2,
    times: s.kind === 'timesPerWeek' ? s.times : 3,
    weeklyAmount: s.kind === 'weeklyTarget' ? s.target : 0,
  };
}

export function HabitEditor({ habitId, open, onClose, defaultGroupId = null }: { habitId: string | null; open: boolean; onClose: (createdId?: string) => void; defaultGroupId?: string | null }) {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const habit = useLiveQuery(() => (habitId ? db.habits.get(habitId) : undefined), [habitId]);
  const groups = useLiveQuery(() => db.habitGroups.toArray(), []) ?? [];
  const [d, setD] = useState<Draft>(() => fromHabit(undefined, today, defaultGroupId));
  const [error, setError] = useState<string | null>(null);
  const [scopeAsk, setScopeAsk] = useState<null | HabitVersion>(null);

  useEffect(() => {
    if (!open) return;
    setD(fromHabit(habit, today, defaultGroupId));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, habit?.id]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const primary = d.metrics[0] && d.trackingType !== 'binary' ? d.metrics[0] : null;

  const setType = (type: TrackingType) => {
    setD((x) => {
      const p = primaryFor(type, x.trackingType !== 'binary' ? x.metrics[0] : undefined);
      const secondary = x.trackingType === 'binary' ? x.metrics : x.metrics.slice(1);
      return { ...x, trackingType: type, metrics: p ? [p, ...secondary] : secondary, schedKind: x.schedKind === 'weeklyTarget' && !p ? 'daily' : x.schedKind };
    });
  };
  const setMetric = (id: string, patch: Partial<HabitMetric>) => set('metrics', d.metrics.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  const setTarget = (id: string, v: number | null) => setD((x) => {
    const targets = { ...x.targets };
    if (v === null || v <= 0) delete targets[id];
    else targets[id] = v;
    return { ...x, targets };
  });

  const buildSchedule = (): HabitSchedule => {
    switch (d.schedKind) {
      case 'weekdays': return { kind: 'weekdays', days: [...d.days].sort() };
      case 'everyN': return { kind: 'everyN', n: Math.max(1, d.n) };
      case 'timesPerWeek': return { kind: 'timesPerWeek', times: Math.min(7, Math.max(1, d.times)) };
      case 'weeklyTarget': return { kind: 'weeklyTarget', metricId: primary!.id, target: d.weeklyAmount };
      default: return { kind: 'daily' };
    }
  };

  const validate = (): string | null => {
    if (!d.name.trim()) return 'Bitte einen Namen eingeben.';
    if (d.trackingType === 'target' && primary && !((d.targets[primary.id] ?? 0) > 0)) return 'Für einen Zielwert bitte ein Ziel größer 0 angeben.';
    if (d.schedKind === 'weekdays' && d.days.length === 0) return 'Bitte mindestens einen Wochentag wählen.';
    if (d.schedKind === 'weeklyTarget' && (!primary || !(d.weeklyAmount > 0))) return 'Bitte eine wöchentliche Gesamtmenge größer 0 angeben.';
    if (d.endDate && d.endDate < d.startDate) return 'Das Enddatum liegt vor dem Startdatum.';
    if (d.metrics.some((m) => !m.name.trim())) return 'Jede Messgröße braucht einen Namen.';
    return null;
  };

  const save = async (scope?: 'from-today' | 'all') => {
    const err = validate();
    if (err) return setError(err);
    const version: HabitVersion = { effectiveFrom: today, schedule: buildSchedule(), targets: Object.fromEntries(Object.entries(d.targets).filter(([k]) => d.metrics.some((m) => m.id === k))), completionMode: d.completionMode };
    const loop = Object.fromEntries(Object.entries(d.loop).filter(([, v]) => v !== '' && v !== undefined && v !== false)) as HabitLoop;
    const base = { twoDayRule: d.twoDayRule, loop: Object.keys(loop).length ? loop : undefined, name: d.name, description: d.description, groupId: d.groupId, icon: d.icon, color: d.color, startDate: d.startDate, endDate: d.endDate || undefined, preferredTime: d.preferredTime || undefined, trackingType: d.trackingType, metrics: d.metrics };
    try {
      if (!habit) {
        const h = await createHabit({ ...base, version });
        toast('Gewohnheit erstellt');
        onClose(h.id);
        return;
      }
      const cur = versionAt(habit, today < habit.startDate ? habit.startDate : today);
      const configChanged = JSON.stringify([cur.schedule, cur.targets, cur.completionMode]) !== JSON.stringify([version.schedule, version.targets, version.completionMode]);
      const hasHistory = habit.startDate < today;
      if (configChanged && hasHistory && !scope) {
        setScopeAsk(version);
        return;
      }
      await updateHabit(habit.id, { ...base, endDate: base.endDate, preferredTime: base.preferredTime });
      if (configChanged) await changeHabitConfig(habit.id, version, scope === 'all' || !hasHistory);
      toast('Gewohnheit gespeichert');
      setScopeAsk(null);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const names = isoWeekdayNames(s.locale, 'short');
  const unitLabel = primary?.kind === 'duration' ? '' : primary?.unit;
  return (
    <>
      <Dialog open={open} onClose={() => onClose()} title={habit ? 'Gewohnheit bearbeiten' : 'Neue Gewohnheit'} size="wide" fullOnMobile initialFocus="#h-name"
        footer={<><button className="btn" onClick={() => onClose()}>{t.common.cancel}</button><button className="btn btn-primary" onClick={() => save()}>{t.common.save}</button></>}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {error && <div className="callout error" role="alert">{error}</div>}
          <div className="field"><label htmlFor="h-name">Name</label><input id="h-name" className="input" value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={120} /></div>
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 6 }}>Art der Erfassung</legend>
            <div className="grid-2" style={{ gap: 8 }}>
              {TYPES.map((ty) => (
                <label key={ty} className="option-card"><input type="radio" name="h-type" checked={d.trackingType === ty} onChange={() => setType(ty)} /><span><strong>{t.trackingType[ty]}</strong><br /><span className="small muted">{t.trackingHint[ty]}</span></span></label>
              ))}
            </div>
          </fieldset>
          {primary && (
            <div className="form-grid">
              {primary.kind === 'number' && <div className="field"><label htmlFor="h-unit">Einheit</label><input id="h-unit" className="input" value={primary.unit ?? ''} placeholder="z. B. Seiten, l, Schritte" onChange={(e) => setMetric(primary.id, { unit: e.target.value })} /></div>}
              <div className="field">
                <label htmlFor="h-target">Tagesziel {d.trackingType === 'target' ? '' : '(optional)'}</label>
                {primary.kind === 'duration'
                  ? <DurationInput id="h-target" seconds={d.targets[primary.id] ?? null} onCommit={(v) => setTarget(primary.id, v)} />
                  : <div className="input-group"><NumberInput id="h-target" value={d.targets[primary.id] ?? null} onCommit={(v) => setTarget(primary.id, v)} />{unitLabel ? <span className="addon">{unitLabel}</span> : null}</div>}
                <span className="hint">Werte über dem Ziel werden vollständig gespeichert.</span>
              </div>
              {primary.kind === 'number' && <div className="field"><label htmlFor="h-step">Schrittweite für +/−</label><NumberInput id="h-step" value={primary.step ?? 1} onCommit={(v) => setMetric(primary.id, { step: v && v > 0 ? v : 1 })} /></div>}
            </div>
          )}
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 6 }}>Rhythmus</legend>
            <select className="select" aria-label="Rhythmus" value={d.schedKind} onChange={(e) => set('schedKind', e.target.value as SchedKind)}>
              {(['daily', 'weekdays', 'everyN', 'timesPerWeek', 'weeklyTarget'] as SchedKind[]).filter((k) => k !== 'weeklyTarget' || primary).map((k) => <option key={k} value={k}>{t.schedule[k]}</option>)}
            </select>
            {d.schedKind === 'weekdays' && (
              <div className="weekday-picker" role="group" aria-label="Wochentage">
                {names.map((n, i) => <button key={i} type="button" aria-pressed={d.days.includes(i)} onClick={() => set('days', d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i])}>{n}</button>)}
              </div>
            )}
            {d.schedKind === 'everyN' && <div className="row"><label htmlFor="h-n">Alle</label><input id="h-n" type="number" min={1} max={365} className="input num" style={{ width: 80 }} value={d.n} onChange={(e) => set('n', Number(e.target.value) || 1)} /><span>Tage</span></div>}
            {d.schedKind === 'timesPerWeek' && (
              <>
                <div className="row"><input aria-label="Tage pro Woche" type="number" min={1} max={7} className="input num" style={{ width: 80 }} value={d.times} onChange={(e) => set('times', Number(e.target.value) || 1)} /><span>Tage pro Woche</span></div>
                <p className="xs muted">Mehrere Einheiten an einem Tag zählen als ein Tag. Einzelne Tage ohne Eintrag gelten nicht als verpasst — bewertet wird am Ende der Woche.</p>
              </>
            )}
            {d.schedKind === 'weeklyTarget' && primary && (
              <>
                <div className="row">
                  {primary.kind === 'duration' ? <DurationInput label="Wöchentliche Gesamtdauer" seconds={d.weeklyAmount || null} onCommit={(v) => set('weeklyAmount', v ?? 0)} /> : <NumberInput aria-label="Wöchentliche Gesamtmenge" value={d.weeklyAmount || null} onCommit={(v) => set('weeklyAmount', v ?? 0)} style={{ width: 120 }} />}
                  <span>{unitLabel} pro Woche</span>
                </div>
                <p className="xs muted">Der Fortschritt wird über die Woche summiert. Erfolg oder Misserfolg steht erst nach Ende der Woche fest.</p>
              </>
            )}
          </fieldset>
          <div className="field">
            <label htmlFor="h-group">Gruppe</label>
            <select id="h-group" className="select" value={d.groupId ?? ''} onChange={(e) => set('groupId', e.target.value || null)}>
              <option value="">Ohne Gruppe</option>
              {groups.filter((g) => !g.archived || g.id === d.groupId).map((g) => ({ g, path: groupPath(groups, g.id).map((x) => x.name).join(' › ') })).sort((a, b) => a.path.localeCompare(b.path, 'de')).map(({ g, path }) => <option key={g.id} value={g.id}>{path}</option>)}
            </select>
          </div>
          <label className="check"><input type="checkbox" checked={d.twoDayRule} onChange={(e) => set('twoDayRule', e.target.checked)} /> Zwei-Tage-Regel</label>
          <p className="xs muted" style={{ marginTop: -8 }}>Ein einzelner verpasster Tag (bzw. eine Woche) unterbricht die Serie nicht — erst zwei hintereinander. Ganz nach dem Motto „nie zweimal hintereinander auslassen“.</p>
          <details className="disclosure" open={!!(d.loop.cue || d.loop.routine || d.loop.reward || d.loop.sanction)}>
            <summary>Gewohnheitsschleife (optional)</summary>
            <div className="disclosure-body">
              <p className="xs muted">Auslöser → Routine → Belohnung: Wann und wo passiert es, was genau tust du, und womit belohnst du dich? Dazu optional ein „Vertrag“ mit Konsequenz und einer Person, der du Rechenschaft gibst.</p>
              <div className="form-grid">
                <div className="field"><label htmlFor="h-cue">Auslöser</label><input id="h-cue" className="input" placeholder="z. B. nach dem Frühstück" value={d.loop.cue ?? ''} onChange={(e) => set('loop', { ...d.loop, cue: e.target.value })} /></div>
                <div className="field"><label htmlFor="h-routine">Routine</label><input id="h-routine" className="input" placeholder="z. B. 10 Minuten lesen" value={d.loop.routine ?? ''} onChange={(e) => set('loop', { ...d.loop, routine: e.target.value })} /></div>
              </div>
              <div className="field"><label htmlFor="h-reward">Belohnung</label><input id="h-reward" className="input" placeholder="z. B. ein guter Kaffee" value={d.loop.reward ?? ''} onChange={(e) => set('loop', { ...d.loop, reward: e.target.value })} /></div>
              <label className="check"><input type="checkbox" checked={!!d.loop.showReward} onChange={(e) => set('loop', { ...d.loop, showReward: e.target.checked })} /> Belohnung anzeigen, wenn ich heute abhake</label>
              <div className="field"><label htmlFor="h-sanction">Konsequenz</label><input id="h-sanction" className="input" placeholder="z. B. 5 € spenden" value={d.loop.sanction ?? ''} onChange={(e) => set('loop', { ...d.loop, sanction: e.target.value })} /></div>
              <label className="check"><input type="checkbox" checked={!!d.loop.showSanction} onChange={(e) => set('loop', { ...d.loop, showSanction: e.target.checked })} /> Konsequenz anzeigen, wenn ich heute „nicht geschafft“ wähle</label>
              <div className="field"><label htmlFor="h-partner">Rechenschaftspartner:in</label><input id="h-partner" className="input" placeholder="z. B. Sam" value={d.loop.partner ?? ''} onChange={(e) => set('loop', { ...d.loop, partner: e.target.value })} /></div>
            </div>
          </details>
          <details className="disclosure">
            <summary>Weitere Optionen</summary>
            <div className="disclosure-body">
              <div className="field"><label htmlFor="h-desc">{t.common.description}</label><textarea id="h-desc" className="textarea" rows={2} value={d.description} onChange={(e) => set('description', e.target.value)} /></div>
              <div className="form-grid">
                <div className="field"><label htmlFor="h-start">Beginn</label><input id="h-start" type="date" className="input" value={d.startDate} onChange={(e) => set('startDate', e.target.value)} /></div>
                <div className="field"><label htmlFor="h-end">Ende (optional)</label><input id="h-end" type="date" className="input" value={d.endDate} onChange={(e) => set('endDate', e.target.value)} /></div>
                <div className="field"><label htmlFor="h-time">Bevorzugte Uhrzeit</label><input id="h-time" type="time" className="input" value={d.preferredTime} onChange={(e) => set('preferredTime', e.target.value)} /></div>
              </div>
              <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="label" style={{ marginBottom: 6 }}>Symbol</legend>
                <div className="chips" role="radiogroup" aria-label="Symbol">
                  {Object.keys(HABIT_ICONS).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={d.icon === k} aria-label={k} className="icon-btn" style={{ border: d.icon === k ? '2px solid var(--accent)' : '1px solid var(--border)' }} onClick={() => set('icon', k)}><HabitIcon name={k} size={16} /></button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="label" style={{ marginBottom: 6 }}>Akzentfarbe (optional)</legend>
                <div className="chips" role="radiogroup" aria-label="Akzentfarbe">
                  <button type="button" role="radio" aria-checked={!d.color} className="chip" onClick={() => set('color', undefined)}>Keine</button>
                  {HABIT_COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={`Farbe ${c}`} onClick={() => set('color', c)} style={{ width: 28, height: 28, borderRadius: 8, background: c, border: d.color === c ? '3px solid var(--text)' : '1px solid var(--border)', cursor: 'pointer' }} />)}
                </div>
              </fieldset>
              <div className="stack-sm">
                <div className="row"><span className="label">Zusätzliche Messgrößen</span><span className="spacer" /><button type="button" className="btn btn-sm btn-ghost" onClick={() => set('metrics', [...d.metrics, { id: uuid(), name: '', kind: 'number', unit: '', step: 1, countsForCompletion: false }])}><Plus size={14} /> Messgröße</button></div>
                <p className="xs muted">z. B. beim Training: Anzahl Übungen, Gewicht, eine kurze Notiz. Lege fest, welche Messgrößen über den Erfolg entscheiden.</p>
                {d.metrics.slice(primary ? 1 : 0).map((m) => (
                  <div key={m.id} className="card stack-sm" style={{ padding: 12 }}>
                    <div className="row-wrap">
                      <input className="input" style={{ flex: 2, minWidth: 140 }} aria-label="Name der Messgröße" placeholder="Name" value={m.name} onChange={(e) => setMetric(m.id, { name: e.target.value })} />
                      <select className="select" style={{ flex: 1, minWidth: 120 }} aria-label="Art" value={m.kind} onChange={(e) => setMetric(m.id, { kind: e.target.value as HabitMetric['kind'], countsForCompletion: e.target.value === 'text' ? false : m.countsForCompletion })}>
                        <option value="number">Zahl</option><option value="duration">Dauer</option><option value="text">Text</option>
                      </select>
                      {m.kind === 'number' && <input className="input" style={{ flex: 1, minWidth: 90 }} aria-label="Einheit" placeholder="Einheit" value={m.unit ?? ''} onChange={(e) => setMetric(m.id, { unit: e.target.value })} />}
                      <button type="button" className="icon-btn" aria-label="Messgröße entfernen" onClick={() => set('metrics', d.metrics.filter((x) => x.id !== m.id))}><Trash2 size={16} /></button>
                    </div>
                    {m.kind !== 'text' && (
                      <div className="row-wrap">
                        <label className="check small"><input type="checkbox" checked={m.countsForCompletion} onChange={(e) => setMetric(m.id, { countsForCompletion: e.target.checked })} /> Zählt für den Erfolg</label>
                        {m.countsForCompletion && (m.kind === 'duration' ? <DurationInput label={`Ziel für ${m.name}`} seconds={d.targets[m.id] ?? null} onCommit={(v) => setTarget(m.id, v)} /> : <NumberInput aria-label={`Ziel für ${m.name}`} placeholder="Ziel" style={{ width: 110 }} value={d.targets[m.id] ?? null} onCommit={(v) => setTarget(m.id, v)} />)}
                      </div>
                    )}
                  </div>
                ))}
                {d.metrics.filter((m) => m.countsForCompletion && d.targets[m.id]).length > 1 && (
                  <div className="field"><label htmlFor="h-mode">Erfolg, wenn …</label>
                    <select id="h-mode" className="select" value={d.completionMode} onChange={(e) => set('completionMode', e.target.value as 'all' | 'any')}><option value="all">alle Ziele erreicht sind</option><option value="any">mindestens ein Ziel erreicht ist</option></select>
                  </div>
                )}
              </div>
            </div>
          </details>
          <button type="submit" hidden />
        </form>
      </Dialog>
      <Dialog open={!!scopeAsk} onClose={() => setScopeAsk(null)} title="Ab wann soll die Änderung gelten?" footer={<button className="btn" onClick={() => setScopeAsk(null)}>{t.common.cancel}</button>}>
        <p className="muted small">Du hast Rhythmus oder Ziele geändert. Damit deine bisherige Statistik stimmt, gilt die Änderung standardmäßig erst ab heute.</p>
        <div className="stack-sm">
          <button className="btn btn-lg btn-primary" data-autofocus onClick={() => save('from-today')}>Ab heute (Verlauf bleibt unverändert)</button>
          <button className="btn btn-lg" onClick={() => save('all')}>Für den gesamten Verlauf</button>
        </div>
      </Dialog>
    </>
  );
}
