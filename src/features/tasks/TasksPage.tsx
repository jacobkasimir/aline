import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, FolderPlus, Inbox, List, Plus, Sun, CalendarRange, Layers } from 'lucide-react';
import { db } from '../../db/db';
import { NONE } from '../../ui/empty';
import type { Priority, Task, TaskProject } from '../../db/types';
import { createProject, deleteProject, moveProject, updateProject, updateTask, allTags } from '../../db/services/tasks';
import { applyFilter, isOverdue, matchesView, sortTasks, type TaskSort, type TaskView } from '../../domain/tasks';
import { addDays, addMonthKey, formatDateKey, formatRelativeDay, monthGrid, monthKey, startOfWeek, weekdayNames } from '../../domain/dates';
import { useSettings, useToday, nowWallTime } from '../../app/context';
import { EmptyState, PageHeader, Segmented } from '../../ui/Basics';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { PromptDialog } from '../../ui/PromptDialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { TaskEditor, PRIORITIES } from './TaskEditor';
import { TaskRow } from './TaskRow';
import { useTaskActions } from './taskActions';
import { canSnooze } from './snooze';
import { Collapsible, PERIOD_SWIPE_CLASS, usePeriodSwipe, withViewTransition } from '../../ui/gestures';
import { Hint } from '../../ui/Hint';

/** True once the list has been on screen for a moment: only rows added later play the enter animation. */
function useListReady(): boolean {
  const ready = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => { ready.current = true; }, 400);
    return () => window.clearTimeout(id);
  }, []);
  return ready.current;
}

interface TaskGroup { key: string; title: string; tasks: Task[]; tone?: 'overdue' }

/** Sections for the list: today → Überfällig/Heute, all → by project, upcoming (by due) → by date. */
export function taskGroups(visible: Task[], view: TaskView, sort: TaskSort, today: string, projects: TaskProject[], dayLabel: (d: string) => string): TaskGroup[] | null {
  if (view === 'today') {
    const overdue = visible.filter((x) => isOverdue(x, today));
    if (!overdue.length) return null;
    const rest = visible.filter((x) => !isOverdue(x, today));
    return [{ key: 'overdue', title: 'Überfällig', tasks: overdue, tone: 'overdue' as const }, ...(rest.length ? [{ key: 'today', title: 'Heute', tasks: rest }] : [])];
  }
  if (view === 'all') {
    const out: TaskGroup[] = [];
    const inbox = visible.filter((x) => !x.projectId || !projects.some((p) => p.id === x.projectId));
    if (inbox.length) out.push({ key: 'inbox', title: t.taskView.inbox, tasks: inbox });
    for (const p of projects) {
      const xs = visible.filter((x) => x.projectId === p.id);
      if (xs.length) out.push({ key: `p:${p.id}`, title: p.name, tasks: xs });
    }
    return out.length > 1 ? out : null;
  }
  if (view === 'upcoming' && sort === 'due') {
    const m = new Map<string, Task[]>();
    for (const x of visible) if (x.dueDate) m.set(x.dueDate, [...(m.get(x.dueDate) ?? []), x]);
    return [...m.entries()].map(([d, xs]) => ({ key: `d:${d}`, title: dayLabel(d), tasks: xs }));
  }
  return null;
}

const VIEWS: { id: TaskView; icon: typeof Inbox }[] = [
  { id: 'inbox', icon: Inbox },
  { id: 'today', icon: Sun },
  { id: 'upcoming', icon: CalendarRange },
  { id: 'all', icon: Layers },
  { id: 'completed', icon: CheckCircle2 },
];

export default function TasksPage() {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') as TaskView) || 'today';
  const layout = params.get('layout') === 'calendar' ? 'calendar' : 'list';
  const openTask = params.get('task');
  const tagParam = params.get('tag');
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [prios, setPrios] = useState<Priority[]>([]);
  const [tags, setTags] = useState<string[]>(tagParam ? [tagParam] : []);
  const [sort, setSort] = useState<TaskSort>('due');
  const [showArchived, setShowArchived] = useState(false);
  const [newProject, setNewProject] = useState(false);
  const [renaming, setRenaming] = useState<TaskProject | null>(null);
  const [deleting, setDeleting] = useState<TaskProject | null>(null);

  const tasks = useLiveQuery(() => db.tasks.toArray(), []);
  const projects = useLiveQuery(() => db.projects.orderBy('order').toArray(), []) ?? NONE;
  const focus = useLiveQuery(() => db.days.get(today), [today]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const tagList = useMemo(() => allTags(tasks ?? []), [tasks]);
  const nowTime = nowWallTime();

  const actions = useTaskActions(today);
  const listReady = useListReady();
  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v === null) next.delete(k);
    else next.set(k, v);
    const apply = () => setParams(next, { replace: k === 'task' ? false : true });
    // Switching view or layout cross-fades (View Transitions API where supported).
    if (k === 'view' || k === 'layout') withViewTransition(apply);
    else apply();
  };

  const weekEnd = addDays(startOfWeek(today, s.weekStart), 6);
  const visible = useMemo(() => {
    if (!tasks) return [];
    const inView = tasks.filter((x) => matchesView(x, view, today));
    const filtered = applyFilter(inView, { priorities: prios, tags, query }, today, weekEnd);
    return sortTasks(filtered, view === 'completed' ? 'created' : sort).sort((a, b) => (view === 'completed' ? (b.completedAt ?? 0) - (a.completedAt ?? 0) : 0));
  }, [tasks, view, prios, tags, query, sort, today, weekEnd]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const v of VIEWS) c[v.id] = v.id === 'completed' ? 0 : (tasks ?? []).filter((x) => matchesView(x, v.id, today)).length;
    for (const p of projects) c[`project:${p.id}`] = (tasks ?? []).filter((x) => x.status === 'open' && x.projectId === p.id).length;
    return c;
  }, [tasks, projects, today]);

  const viewTitle = view.startsWith('project:') ? projectMap.get(view.slice(8))?.name ?? 'Projekt' : t.taskView[view as keyof typeof t.taskView];

  const taskMenu = (task: Task): MenuEntry[] => [
    ...(task.status === 'open' && task.dueDate !== today ? [{ label: 'Auf heute verschieben', onSelect: () => updateTask(task.id, { dueDate: today }) }] : []),
    ...(canSnooze(task, today) ? [{ label: 'Auf morgen verschieben', onSelect: () => void actions.snooze(task) }] : []),
    { label: task.status === 'done' ? 'Wieder öffnen' : 'Erledigen', onSelect: () => void actions.setDone(task, task.status !== 'done') },
    { label: `${t.common.edit} …`, onSelect: () => setParam('task', task.id) },
    { separator: true },
    { heading: 'Verschieben nach' },
    { label: t.taskView.inbox, disabled: task.projectId === null, onSelect: () => updateTask(task.id, { projectId: null }) },
    ...projects.filter((p) => !p.archived).map((p) => ({ label: p.name, disabled: task.projectId === p.id, onSelect: () => updateTask(task.id, { projectId: p.id }) })),
    { separator: true },
    { label: t.common.delete, danger: true, onSelect: () => void actions.remove(task) },
  ];

  const groups = taskGroups(visible, view, sort, today, projects, (d) => formatRelativeDay(d, today, s.locale));
  const focusIds = new Set([...(focus?.focusTaskIds ?? []), ...(focus?.mainTaskId ? [focus.mainTaskId] : [])]);
  const row = (task: Task) => (
    <TaskRow key={task.id} task={task} today={today} nowTime={nowTime} locale={s.locale} project={task.projectId ? projectMap.get(task.projectId) : undefined} onOpen={() => setParam('task', task.id)} menu={taskMenu(task)} focused={focusIds.has(task.id)} enter={listReady} />
  );

  const viewSelect = (
    <div className="show-mobile field" style={{ marginBottom: 12 }}>
      <label htmlFor="task-view-mobile" className="sr-only">Ansicht</label>
      <select id="task-view-mobile" className="select" value={view} onChange={(e) => setParam('view', e.target.value)}>
        {VIEWS.map((v) => <option key={v.id} value={v.id}>{t.taskView[v.id as keyof typeof t.taskView]}</option>)}
        {projects.filter((p) => !p.archived).map((p) => <option key={p.id} value={`project:${p.id}`}>Projekt: {p.name}</option>)}
      </select>
    </div>
  );

  return (
    <div className="page">
      <PageHeader
        title={t.nav.tasks}
        actions={
          <>
            <Segmented label="Darstellung" value={layout} onChange={(v) => setParam('layout', v === 'calendar' ? 'calendar' : null)} options={[{ value: 'list', label: <><List size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Liste</> }, { value: 'calendar', label: <><CalendarDays size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> Kalender</> }]} />
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Aufgabe</button>
          </>
        }
      />
      {layout === 'calendar' ? (
        <TaskCalendar tasks={tasks ?? []} today={today} weekStart={s.weekStart} locale={s.locale} onOpen={(id) => setParam('task', id)} />
      ) : (
        <div className="split">
          <aside className="hide-mobile stack-sm" aria-label="Aufgabenansichten">
            <nav className="stack-sm">
              {VIEWS.map((v) => {
                const I = v.icon;
                return (
                  <button key={v.id} type="button" className="nav-item" style={{ border: 0, cursor: 'pointer', background: view === v.id ? 'var(--surface)' : 'transparent', boxShadow: view === v.id ? 'inset 0 0 0 1px var(--border)' : undefined }} aria-current={view === v.id ? 'page' : undefined} onClick={() => setParam('view', v.id)}>
                    <I size={16} /> {t.taskView[v.id as keyof typeof t.taskView]}
                    {counts[v.id] ? <span className="badge" style={{ marginLeft: 'auto' }}>{counts[v.id]}</span> : null}
                  </button>
                );
              })}
            </nav>
            <div className="section-head" style={{ marginTop: 16, marginBottom: 4 }}>
              <span className="nav-section-label" style={{ padding: '0 10px' }}>Projekte</span>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Neues Projekt" onClick={() => setNewProject(true)}><FolderPlus size={16} /></button>
            </div>
            <ul className="list stack-sm">
              {projects.filter((p) => showArchived || !p.archived).map((p, i, arr) => (
                <li key={p.id} className="tree-item" aria-current={view === `project:${p.id}` ? 'true' : undefined}>
                  <button type="button" className="tree-link" onClick={() => setParam('view', `project:${p.id}`)}>
                    <span>{p.name}</span>{p.archived && <span className="badge">{t.common.archived}</span>}
                  </button>
                  {counts[`project:${p.id}`] ? <span className="badge">{counts[`project:${p.id}`]}</span> : null}
                  <span className="tree-actions">
                    <Menu size="sm" label={`Aktionen für ${p.name}`} items={[
                      { label: t.common.rename, onSelect: () => setRenaming(p) },
                      { label: t.common.moveUp, disabled: i === 0, onSelect: () => moveProject(p.id, -1) },
                      { label: t.common.moveDown, disabled: i === arr.length - 1, onSelect: () => moveProject(p.id, 1) },
                      { label: p.archived ? t.common.unarchive : t.common.archive, onSelect: () => updateProject(p.id, { archived: !p.archived }) },
                      { separator: true },
                      { label: `${t.common.delete} …`, danger: true, onSelect: () => setDeleting(p) },
                    ]} />
                  </span>
                </li>
              ))}
            </ul>
            {projects.some((p) => p.archived) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowArchived((x) => !x)}><Archive size={14} /> {showArchived ? t.common.hideArchived : t.common.showArchived}</button>}
            {projects.length === 0 && <p className="small muted" style={{ padding: '0 10px' }}>Projekte bündeln zusammengehörige Aufgaben.</p>}
          </aside>
          <section aria-labelledby="task-view-title" style={{ minWidth: 0 }}>
            {viewSelect}
            <div className="section-head">
              <h2 id="task-view-title">{viewTitle}</h2>
              <div className="row">
                <label htmlFor="task-sort" className="sr-only">Sortierung</label>
                <select id="task-sort" className="select" style={{ width: 'auto', minHeight: 32 }} value={sort} onChange={(e) => setSort(e.target.value as TaskSort)} disabled={view === 'completed'}>
                  <option value="due">Nach Fälligkeit</option>
                  <option value="priority">Nach Priorität</option>
                  <option value="created">Neueste zuerst</option>
                  <option value="title">Alphabetisch</option>
                  <option value="manual">Erstellungsreihenfolge</option>
                </select>
              </div>
            </div>
            <div className="stack-sm" style={{ marginBottom: 12 }}>
              <input className="input" type="search" placeholder="Aufgaben filtern …" aria-label="Aufgaben filtern" value={query} onChange={(e) => setQuery(e.target.value)} />
              <div className="chips" role="group" aria-label="Nach Priorität filtern">
                {PRIORITIES.map((p) => <button key={p} type="button" className="chip" aria-pressed={prios.includes(p)} onClick={() => setPrios((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x, p]))}>{t.priority[p]}</button>)}
                {tagList.map((tag) => <button key={tag} type="button" className="chip" aria-pressed={tags.includes(tag)} onClick={() => setTags((x) => (x.includes(tag) ? x.filter((y) => y !== tag) : [...x, tag]))}>#{tag}</button>)}
                {(prios.length > 0 || tags.length > 0 || query) && <button type="button" className="chip" onClick={() => { setPrios([]); setTags([]); setQuery(''); }}>Filter zurücksetzen</button>}
              </div>
            </div>
            {tasks === undefined ? null : visible.length === 0 ? (
              <div className="card">
                <EmptyState icon={<CheckCircle2 size={20} />} title={query || prios.length || tags.length ? 'Keine passenden Aufgaben' : view === 'completed' ? 'Noch nichts erledigt' : 'Alles erledigt hier'} action={view !== 'completed' ? <button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> Aufgabe hinzufügen</button> : undefined}>
                  {view === 'today' ? 'Keine fälligen oder überfälligen Aufgaben für heute.' : view === 'inbox' ? 'Im Eingang landen Aufgaben ohne Projekt.' : view === 'upcoming' ? 'Aufgaben mit einem künftigen Datum erscheinen hier.' : undefined}
                </EmptyState>
              </div>
            ) : (
              <div className="stack">
                {groups ? groups.map((g) => (
                  <Collapsible key={g.key} storageKey={`tasks:${view.startsWith('project:') ? 'project' : view}:${g.key}`} title={g.title} count={g.tasks.length} labelClassName={g.tone === 'overdue' ? 'overdue' : ''}>
                    <ul className="list card card-flush">{g.tasks.map(row)}</ul>
                    {g.tone === 'overdue' && <p className="xs muted" style={{ marginTop: 6 }}>Überfällige Aufgaben werden nie automatisch verschoben. Nutze das Aktionsmenü (oder wische nach links), um sie neu zu planen, oder erledige sie.</p>}
                  </Collapsible>
                )) : <ul className="list card card-flush">{visible.map(row)}</ul>}
                <Hint id="task-gestures" className="show-mobile">Wischen: nach rechts erledigen, nach links bearbeiten, verschieben oder löschen · Lange drücken: alle Aktionen</Hint>
              </div>
            )}
          </section>
        </div>
      )}
      <TaskEditor open={creating || !!openTask} taskId={creating ? null : openTask} onClose={() => { setCreating(false); if (openTask) setParam('task', null); }} defaults={view.startsWith('project:') ? { projectId: view.slice(8) } : view === 'today' ? { dueDate: today } : undefined} />
      <PromptDialog open={newProject} title="Neues Projekt" label={t.common.name} confirmLabel={t.common.create} onClose={() => setNewProject(false)} onSubmit={async (name) => { const p = await createProject(name); setParam('view', `project:${p.id}`); }} />
      <PromptDialog open={!!renaming} title="Projekt umbenennen" label={t.common.name} initial={renaming?.name} onClose={() => setRenaming(null)} onSubmit={(name) => updateProject(renaming!.id, { name })} />
      <DeleteProjectDialog project={deleting} projects={projects} taskCount={deleting ? (tasks ?? []).filter((x) => x.projectId === deleting.id).length : 0} onClose={() => setDeleting(null)} onDone={(msg) => { toast(msg); if (view === `project:${deleting?.id}`) setParam('view', 'inbox'); }} confirm={confirm} />
    </div>
  );
}

function DeleteProjectDialog({ project, projects, taskCount, onClose, onDone, confirm }: { project: TaskProject | null; projects: TaskProject[]; taskCount: number; onClose: () => void; onDone: (msg: string) => void; confirm: ReturnType<typeof useConfirm> }) {
  const [policy, setPolicy] = useState<'move' | 'delete'>('move');
  const [target, setTarget] = useState<string>('');
  if (!project) return null;
  const run = async () => {
    if (policy === 'delete' && taskCount > 0) {
      const ok = await confirm({ title: `${taskCount} Aufgaben endgültig löschen?`, body: 'Die Aufgaben dieses Projekts werden gelöscht. Das kann nicht rückgängig gemacht werden.', confirmLabel: 'Endgültig löschen', danger: true });
      if (!ok) return;
    }
    await deleteProject(project.id, policy === 'move' ? { kind: 'move', to: target || null } : { kind: 'delete' });
    onClose();
    onDone(`Projekt „${project.name}“ gelöscht`);
  };
  return (
    <Dialog open onClose={onClose} title={`Projekt „${project.name}“ löschen`} footer={<><button className="btn" onClick={onClose}>{t.common.cancel}</button><button className="btn btn-danger-solid" onClick={run}>Projekt löschen</button></>}>
      {taskCount === 0 ? <p className="muted">Das Projekt enthält keine Aufgaben.</p> : (
        <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label" style={{ marginBottom: 8 }}>Was soll mit den {taskCount} Aufgaben passieren?</legend>
          <label className="option-card"><input type="radio" name="pp" checked={policy === 'move'} onChange={() => setPolicy('move')} /><div className="stack-sm" style={{ flex: 1 }}><span>Verschieben nach</span>
            <select className="select" aria-label="Zielprojekt" value={target} onChange={(e) => setTarget(e.target.value)} disabled={policy !== 'move'}>
              <option value="">{t.taskView.inbox}</option>
              {projects.filter((p) => p.id !== project.id && !p.archived).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></div></label>
          <label className="option-card"><input type="radio" name="pp" checked={policy === 'delete'} onChange={() => setPolicy('delete')} /><span>Aufgaben ebenfalls löschen</span></label>
        </fieldset>
      )}
    </Dialog>
  );
}

function TaskCalendar({ tasks, today, weekStart, locale, onOpen }: { tasks: Task[]; today: string; weekStart: number; locale: string; onOpen: (id: string) => void }) {
  const [month, setMonth] = useState(monthKey(today));
  const [creatingOn, setCreatingOn] = useState<string | null>(null);
  const days = monthGrid(month, weekStart);
  const byDate = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const x of tasks) if (x.dueDate) m.set(x.dueDate, [...(m.get(x.dueDate) ?? []), x]);
    return m;
  }, [tasks]);
  const names = weekdayNames(locale, weekStart, 'short');
  // Swipe left/right on the grid changes the month; the arrow buttons stay and animate the same way.
  const period = usePeriodSwipe<HTMLDivElement>({ onPrev: () => setMonth((m) => addMonthKey(m, -1)), onNext: () => setMonth((m) => addMonthKey(m, 1)) });
  return (
    <div className="stack">
      <div className="row-wrap">
        <button type="button" className="icon-btn" aria-label="Vorheriger Monat" onClick={() => period.go(-1)}><ChevronLeft size={18} /></button>
        <h2 style={{ minWidth: 150, textAlign: 'center' }} aria-live="polite">{formatDateKey(`${month}-01`, locale, { month: 'long', year: 'numeric' })}</h2>
        <button type="button" className="icon-btn" aria-label="Nächster Monat" onClick={() => period.go(1)}><ChevronRight size={18} /></button>
        <button type="button" className="btn btn-sm" onClick={() => setMonth(monthKey(today))}>{t.common.today}</button>
      </div>
      <div ref={period.ref} className={`cal ${PERIOD_SWIPE_CLASS}`} role="grid" aria-label="Aufgabenkalender" {...period.handlers}>
        {names.map((n) => <div key={n} className="cal-head" role="columnheader">{n}</div>)}
        {days.map((d) => {
          const items = byDate.get(d) ?? [];
          return (
            <div key={d} role="gridcell" className={`cal-cell ${d.slice(0, 7) !== month ? 'outside' : ''} ${d === today ? 'today' : ''}`}>
              <button type="button" className="daynum" style={{ border: 0, background: d === today ? 'var(--accent)' : 'transparent', cursor: 'pointer' }} aria-label={`Aufgabe am ${formatDateKey(d, locale)} anlegen`} onClick={() => setCreatingOn(d)}>{Number(d.slice(8))}</button>
              {items.slice(0, 4).map((x) => <button key={x.id} type="button" className={`cal-item ${x.status === 'done' ? 'done' : ''}`} onClick={() => onOpen(x.id)} title={x.title}>{x.dueTime ? `${x.dueTime} ` : ''}{x.title}</button>)}
              {items.length > 4 && <span className="xs muted">+{items.length - 4} weitere</span>}
            </div>
          );
        })}
      </div>
      <TaskEditor open={!!creatingOn} taskId={null} defaults={{ dueDate: creatingOn ?? undefined }} onClose={() => setCreatingOn(null)} />
    </div>
  );
}
