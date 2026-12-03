import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, CalendarCheck2, Plus } from 'lucide-react';
import { db } from '../../db/db';
import { NONE } from '../../ui/empty';
import type { Habit, HabitGroup, HabitLog } from '../../db/types';
import { useSettings, useToday } from '../../app/context';
import { EmptyState, PageHeader } from '../../ui/Basics';
import { t } from '../../i18n/de';
import { HabitsHeatmap } from './HabitsHeatmap';
import { HabitCard } from './HabitCard';
import { HabitEditor } from './HabitEditor';
import { DayEditor } from './DayEditor';
import { GroupTree } from './GroupTree';
import { childrenOf, groupPath } from './groups';
import { Collapsible } from '../../ui/gestures';
import { Hint } from '../../ui/Hint';

export function descendantGroupIds(groups: HabitGroup[], id: string): Set<string> {
  const out = new Set([id]);
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) if (g.parentId && out.has(g.parentId) && !out.has(g.id)) { out.add(g.id); added = true; }
  }
  return out;
}

/** Orders habits by group tree (depth-first) then by habit order. */
export function groupedHabits(habits: Habit[], groups: HabitGroup[]): { group: HabitGroup | null; path: string; habits: Habit[] }[] {
  const out: { group: HabitGroup | null; path: string; habits: Habit[] }[] = [];
  const walk = (parent: string | null) => {
    for (const g of childrenOf(groups, parent)) {
      const hs = habits.filter((h) => h.groupId === g.id).sort((a, b) => a.order - b.order);
      if (hs.length) out.push({ group: g, path: groupPath(groups, g.id).map((x) => x.name).join(' › '), habits: hs });
      walk(g.id);
    }
  };
  const loose = habits.filter((h) => !h.groupId || !groups.some((g) => g.id === h.groupId)).sort((a, b) => a.order - b.order);
  if (loose.length) out.push({ group: null, path: 'Ohne Gruppe', habits: loose });
  walk(null);
  return out;
}

export default function HabitsPage() {
  const s = useSettings();
  const today = useToday();
  const [params, setParams] = useSearchParams();
  const groupSel = params.get('group');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [editDay, setEditDay] = useState<{ habit: Habit; date: string } | null>(null);
  const habits = useLiveQuery(() => db.habits.toArray(), []);
  const groups = useLiveQuery(() => db.habitGroups.toArray(), []) ?? NONE;
  // Complete history: streaks need it, and the calendars can page back freely.
  const logs = useLiveQuery(() => db.habitLogs.toArray(), []) ?? NONE;
  const logsByHabit = useMemo(() => {
    const m = new Map<string, HabitLog[]>();
    for (const l of logs) m.set(l.habitId, [...(m.get(l.habitId) ?? []), l]);
    return m;
  }, [logs]);

  const selectedIds = groupSel ? descendantGroupIds(groups, groupSel) : null;
  const pool = (habits ?? []).filter((h) => (showArchived ? h.archived : !h.archived) && (!selectedIds || (h.groupId && selectedIds.has(h.groupId))));
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of habits ?? []) if (!h.archived && h.groupId) m.set(h.groupId, (m.get(h.groupId) ?? 0) + 1);
    return m;
  }, [habits]);

  const setGroup = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set('group', id);
    else n.delete('group');
    setParams(n, { replace: true });
  };

  const breadcrumb = groupSel ? groupPath(groups, groupSel) : [];

  return (
    <div className="page">
      <PageHeader title={t.nav.habits} subtitle={breadcrumb.length ? undefined : 'Was du regelmäßig tust — ohne Druck.'}
        actions={<><button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Gewohnheit</button></>}>
        {breadcrumb.length > 0 && (
          <nav className="breadcrumbs" aria-label="Pfad" style={{ marginBottom: 4 }}>
            <button type="button" onClick={() => setGroup(null)}>Alle</button>
            {breadcrumb.map((g) => <span key={g.id} className="row" style={{ gap: 4 }}>›<button type="button" onClick={() => setGroup(g.id)}>{g.name}</button></span>)}
          </nav>
        )}
      </PageHeader>
      <div className="split">
        <aside className="stack-sm" aria-label="Gruppen">
          <div className="hide-mobile"><GroupTree groups={groups} selected={groupSel} onSelect={setGroup} showArchived={showArchived} counts={counts} /></div>
          <div className="show-mobile field">
            <label htmlFor="hg-mobile" className="sr-only">Gruppe</label>
            <select id="hg-mobile" className="select" value={groupSel ?? ''} onChange={(e) => setGroup(e.target.value || null)}>
              <option value="">Alle Gruppen</option>
              {groups.filter((g) => !g.archived).map((g) => <option key={g.id} value={g.id}>{groupPath(groups, g.id).map((x) => x.name).join(' › ')}</option>)}
            </select>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowArchived((x) => !x)}><Archive size={14} /> {showArchived ? 'Aktive zeigen' : 'Archivierte Gewohnheiten'}</button>
        </aside>
        <section style={{ minWidth: 0 }} className="stack">
          {habits === undefined ? null : pool.length === 0 ? (
            <div className="card"><EmptyState icon={<CalendarCheck2 size={20} />} title={showArchived ? 'Keine archivierten Gewohnheiten' : 'Noch keine Gewohnheiten'} action={!showArchived ? <button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> Gewohnheit anlegen</button> : undefined}>
              {!showArchived && 'Erfasse einfache Häkchen, Mengen wie „2,5 l Wasser“, Dauer oder Wochenziele.'}
            </EmptyState></div>
          ) : (
            <>
              <Hint id="habit-gestures" className="hcard-hint">{s.habitOneTapCheck ? 'Tippen: abhaken / leeren · Lange drücken oder Rechtsklick: Geschafft, In Arbeit, Nicht geschafft, Überspringen, Kommentar' : 'Tippen: Menü öffnen · Lange drücken: abhaken / leeren'}<span className="show-mobile"> · Kalender seitlich wischen: Woche/Monat wechseln · Kopfzeile lange drücken: bearbeiten</span></Hint>
              {groupedHabits(pool, groups).map(({ group, path, habits: hs }) => (
                <Collapsible key={group?.id ?? 'none'} storageKey={`habits:${group?.id ?? 'none'}`} title={path} count={hs.length}>
                  <div className="stack-sm">
                    {hs.map((h) => <HabitCard key={h.id} habit={h} logs={logsByHabit.get(h.id) ?? NONE} today={today} onEditValues={(d) => setEditDay({ habit: h, date: d })} onEdit={() => setEditing(h.id)} />)}
                  </div>
                </Collapsible>
              ))}
              <HabitsHeatmap habits={pool} today={today} locale={s.locale} weekStart={s.weekStart} />
            </>
          )}
        </section>
      </div>
      <HabitEditor open={creating} habitId={null} defaultGroupId={groupSel} onClose={() => setCreating(false)} />
      <HabitEditor open={editing !== null} habitId={editing} defaultGroupId={null} onClose={() => setEditing(null)} />
      <DayEditor habit={editDay?.habit ?? null} date={editDay?.date ?? null} onClose={() => setEditDay(null)} />
    </div>
  );
}
