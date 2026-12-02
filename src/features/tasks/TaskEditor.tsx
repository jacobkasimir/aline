import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, Plus, Repeat, Trash2, X } from 'lucide-react';
import { db } from '../../db/db';
import type { ChecklistItem, Priority, Task } from '../../db/types';
import { allTags, createSeries, createTask, deleteTasks, editSeriesFrom, restoreTasks, setTaskStatus, stopSeries, updateTask } from '../../db/services/tasks';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { TagInput } from '../../ui/inputs';
import { RecurrenceEditor, describeRule } from '../../ui/RecurrenceEditor';
import { useSettings, useToday } from '../../app/context';
import { t } from '../../i18n/de';
import { uuid } from '../../domain/ids';
import type { RecurrenceRule } from '../../domain/recurrence';
import { LinksPanel } from '../shared/LinksPanel';
import { RemindersInline } from '../shared/RemindersInline';

export const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low'];

interface Draft {
  title: string;
  description: string;
  priority: Priority;
  dueDate: string;
  dueTime: string;
  projectId: string | null;
  tags: string[];
  checklist: ChecklistItem[];
}

const toDraft = (t?: Partial<Task>): Draft => ({
  title: t?.title ?? '',
  description: t?.description ?? '',
  priority: t?.priority ?? 'medium',
  dueDate: t?.dueDate ?? '',
  dueTime: t?.dueTime ?? '',
  projectId: t?.projectId ?? null,
  tags: t?.tags ?? [],
  checklist: t?.checklist ?? [],
});

/** Create (taskId = null) or edit an existing task. */
export function TaskEditor({ taskId, open, onClose, defaults }: { taskId: string | null; open: boolean; onClose: () => void; defaults?: Partial<Task> }) {
  const s = useSettings();
  const today = useToday();
  const confirm = useConfirm();
  const toast = useToast();
  const task = useLiveQuery(() => (taskId ? db.tasks.get(taskId) : undefined), [taskId]);
  const series = useLiveQuery(() => (task?.seriesId ? db.taskSeries.get(task.seriesId) : undefined), [task?.seriesId]);
  const projects = useLiveQuery(() => db.projects.orderBy('order').toArray(), []) ?? [];
  const tagSuggestions = useLiveQuery(async () => allTags(await db.tasks.toArray()), []) ?? [];
  const [d, setD] = useState<Draft>(toDraft(defaults));
  const [repeat, setRepeat] = useState<RecurrenceRule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadedFor = useRef('');

  useEffect(() => {
    if (!open) return;
    if (taskId && task && loadedFor.current !== taskId) {
      loadedFor.current = taskId;
      setD(toDraft(task));
      setRepeat(null);
    } else if (!taskId) {
      loadedFor.current = '';
      setD(toDraft(defaults));
      setRepeat(null);
    }
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, taskId, task?.id]);
  useEffect(() => { if (!open) loadedFor.current = ''; }, [open]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const save = async () => {
    if (!d.title.trim()) {
      setError('Bitte einen Titel eingeben.');
      return;
    }
    if (repeat && !d.dueDate) {
      setError('Für eine Wiederholung wird ein Startdatum benötigt.');
      return;
    }
    setBusy(true);
    try {
      const input = { title: d.title, description: d.description, priority: d.priority, dueDate: d.dueDate || undefined, dueTime: d.dueDate && d.dueTime ? d.dueTime : undefined, projectId: d.projectId, tags: d.tags, checklist: d.checklist };
      if (!taskId) {
        if (repeat) await createSeries({ ...input, rule: repeat, anchorDate: d.dueDate }, today);
        else await createTask(input);
        toast(repeat ? 'Wiederkehrende Aufgabe erstellt' : 'Aufgabe erstellt');
      } else if (task?.seriesId && task.occurrenceDate) {
        const scope = await chooseScope();
        if (scope === null) { setBusy(false); return; }
        if (scope === 'this') await updateTask(task.id, { ...input, dueDate: input.dueDate, dueTime: input.dueTime });
        else {
          await updateTask(task.id, { checklist: d.checklist });
          await editSeriesFrom(task.seriesId, task.occurrenceDate, { ...input, dueTime: input.dueTime ?? '', rule: repeat ?? undefined }, today);
        }
      } else {
        await updateTask(taskId, { ...input });
        if (repeat && d.dueDate) {
          // Convert a one-off task into a series starting at its due date.
          await deleteTasks([taskId]);
          await createSeries({ ...input, rule: repeat, anchorDate: d.dueDate }, today);
        }
      }
      onClose();
    } catch (e) {
      setError((e as Error).message || 'Speichern fehlgeschlagen. Deine Eingaben sind noch da.');
    } finally {
      setBusy(false);
    }
  };

  const [scopeResolve, setScopeResolve] = useState<((v: 'this' | 'future' | null) => void) | null>(null);
  const chooseScope = () => new Promise<'this' | 'future' | null>((resolve) => setScopeResolve(() => resolve));
  const resolveScope = (v: 'this' | 'future' | null) => { scopeResolve?.(v); setScopeResolve(null); };

  const remove = async () => {
    if (!task) return;
    const snap = await deleteTasks([task.id]);
    onClose();
    toast('Aufgabe gelöscht', { undo: () => restoreTasks(snap) });
  };

  const addChecklist = () => set('checklist', [...d.checklist, { id: uuid(), text: '', done: false }]);
  const moveItem = (i: number, dir: -1 | 1) => {
    const arr = [...d.checklist];
    const j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    set('checklist', arr);
  };

  const isNew = !taskId;
  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={isNew ? 'Neue Aufgabe' : 'Aufgabe bearbeiten'}
        size="wide"
        fullOnMobile
        initialFocus="#task-title"
        footer={
          <>
            {!isNew && task && (
              <>
                <button type="button" className="btn btn-danger" onClick={remove}><Trash2 size={16} /> {t.common.delete}</button>
                <button type="button" className="btn" onClick={async () => { await setTaskStatus(task.id, task.status !== 'done'); onClose(); }}>{task.status === 'done' ? 'Wieder öffnen' : 'Erledigen'}</button>
              </>
            )}
            <span className="spacer" />
            <button type="button" className="btn" onClick={onClose}>{t.common.cancel}</button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>{t.common.save}</button>
          </>
        }
      >
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {error && <div className="callout error" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="task-title">{t.common.title}</label>
            <input id="task-title" className="input" value={d.title} onChange={(e) => set('title', e.target.value)} aria-invalid={error && !d.title.trim() ? true : undefined} maxLength={500} />
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="task-due">Fällig am</label>
              <input id="task-due" type="date" className="input" value={d.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="task-time">Uhrzeit (optional)</label>
              <input id="task-time" type="time" className="input" value={d.dueTime} disabled={!d.dueDate} onChange={(e) => set('dueTime', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="task-prio">Priorität</label>
              <select id="task-prio" className="select" value={d.priority} onChange={(e) => set('priority', e.target.value as Priority)}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{t.priority[p]}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="task-project">Projekt</label>
              <select id="task-project" className="select" value={d.projectId ?? ''} onChange={(e) => set('projectId', e.target.value || null)}>
                <option value="">{t.taskView.inbox}</option>
                {projects.filter((p) => !p.archived || p.id === d.projectId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="task-desc">{t.common.description}</label>
            <textarea id="task-desc" className="textarea" rows={3} value={d.description} onChange={(e) => set('description', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="task-tags">{t.common.tags}</label>
            <TagInput id="task-tags" value={d.tags} onChange={(v) => set('tags', v)} suggestions={tagSuggestions} />
          </div>
          <div className="stack-sm">
            <div className="row"><span className="label">Checkliste</span><span className="spacer" /><button type="button" className="btn btn-sm btn-ghost" onClick={addChecklist}><Plus size={14} /> Punkt</button></div>
            <ul className="list stack-sm">
              {d.checklist.map((c, i) => (
                <li key={c.id} className="row">
                  <input type="checkbox" className="checkbox-round" style={{ width: 18, height: 18 }} checked={c.done} aria-label={`${c.text || 'Punkt'} erledigt`} onChange={(e) => set('checklist', d.checklist.map((x) => (x.id === c.id ? { ...x, done: e.target.checked } : x)))} />
                  <input className="input" value={c.text} aria-label={`Checklistenpunkt ${i + 1}`} onChange={(e) => set('checklist', d.checklist.map((x) => (x.id === c.id ? { ...x, text: e.target.value } : x)))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addChecklist(); } }} />
                  <button type="button" className="icon-btn icon-btn-sm" aria-label={t.common.moveUp} disabled={i === 0} onClick={() => moveItem(i, -1)}><ArrowUp size={14} /></button>
                  <button type="button" className="icon-btn icon-btn-sm" aria-label={t.common.moveDown} disabled={i === d.checklist.length - 1} onClick={() => moveItem(i, 1)}><ArrowDown size={14} /></button>
                  <button type="button" className="icon-btn icon-btn-sm" aria-label="Punkt entfernen" onClick={() => set('checklist', d.checklist.filter((x) => x.id !== c.id))}><X size={14} /></button>
                </li>
              ))}
            </ul>
          </div>
          <details className="disclosure" open={!!repeat || !!series}>
            <summary><Repeat size={15} /> Wiederholung</summary>
            <div className="disclosure-body">
              {series ? (
                <>
                  <p className="small">Teil einer Serie: <strong>{describeRule(series.rule, s.locale)}</strong>{!series.active && ' (beendet)'}</p>
                  <label className="check"><input type="checkbox" checked={!!repeat} onChange={(e) => setRepeat(e.target.checked ? series.rule : null)} /> Regel für diesen und alle folgenden Termine ändern</label>
                  {repeat && <RecurrenceEditor value={repeat} onChange={setRepeat} locale={s.locale} idPrefix="task-rec" />}
                  {series.active && (
                    <button type="button" className="btn btn-sm btn-danger" style={{ alignSelf: 'flex-start' }} onClick={async () => {
                      if (await confirm({ title: 'Serie beenden?', body: 'Es werden keine neuen Termine mehr erzeugt. Zukünftige offene Termine werden entfernt; erledigte bleiben erhalten.', confirmLabel: 'Serie beenden', danger: true })) {
                        await stopSeries(series.id, true, today);
                        toast('Serie beendet');
                        onClose();
                      }
                    }}>Serie beenden</button>
                  )}
                </>
              ) : (
                <>
                  <label className="check"><input type="checkbox" checked={!!repeat} onChange={(e) => setRepeat(e.target.checked ? { freq: 'weekly', interval: 1 } : null)} /> Aufgabe wiederholen</label>
                  {repeat && <RecurrenceEditor value={repeat} onChange={setRepeat} locale={s.locale} idPrefix="task-rec" />}
                  {repeat && <p className="xs muted">Jeder Termin wird eine eigene Aufgabe. Wenn du einen Termin erledigst, bleiben die anderen offen. Das Fälligkeitsdatum ist der erste Termin.</p>}
                </>
              )}
            </div>
          </details>
          {!isNew && task && (
            <>
              <RemindersInline sourceType="task" sourceId={task.id} title={d.title || task.title} defaultDate={d.dueDate || undefined} />
              <LinksPanel self={{ type: 'task', id: task.id }} />
            </>
          )}
          <button type="submit" hidden />
        </form>
      </Dialog>
      <Dialog open={!!scopeResolve} onClose={() => resolveScope(null)} title="Wiederkehrende Aufgabe ändern" footer={<button type="button" className="btn" onClick={() => resolveScope(null)}>{t.common.cancel}</button>}>
        <p className="muted">Welche Termine sollen geändert werden?</p>
        <div className="stack-sm">
          <button type="button" className="btn btn-lg" data-autofocus onClick={() => resolveScope('this')}>Nur diesen Termin</button>
          <button type="button" className="btn btn-lg" onClick={() => resolveScope('future')}>Diesen und alle folgenden Termine</button>
        </div>
      </Dialog>
    </>
  );
}
