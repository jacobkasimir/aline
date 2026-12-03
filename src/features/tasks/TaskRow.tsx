import { useEffect, useRef, useState } from 'react';
import { haptic } from '../../app/haptics';
import { CalendarClock, Check, Sunrise, Pencil, Repeat, ListChecks, Star, Trash2 } from 'lucide-react';
import type { Task, TaskProject } from '../../db/types';
import { formatRelativeDay } from '../../domain/dates';
import { isOverdue } from '../../domain/tasks';
import { t } from '../../i18n/de';
import { Menu, type MenuEntry } from '../../ui/Menu';
import { ActionSheet, SwipeActions, animateCollapse, prefersReducedMotion, resetAnimations, type SwipeActionsHandle, type SwipeTrayAction } from '../../ui/gestures';
import { canSnooze } from './snooze';
import { COMPLETE_ANIMATION_MS, useTaskActions } from './taskActions';

export function PriorityLabel({ p }: { p: Task['priority'] }) {
  if (p === 'medium') return null;
  return <span className={`prio prio-${p}`}>{p === 'urgent' ? '!!' : p === 'high' ? '!' : '↓'} {t.priority[p]}</span>;
}

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, prefersReducedMotion() ? 0 : ms));

/**
 * Task list row. Touch gestures (all also in the row's "…" menu):
 *   swipe right → erledigen (undo toast) · swipe left → Bearbeiten / Morgen / Löschen
 *   (full left swipe deletes, with undo) · long press → action sheet with the menu entries.
 */
export function TaskRow({ task, today, nowTime, locale, project, onOpen, menu, focused, enter }: { task: Task; today: string; nowTime: string; locale: string; project?: TaskProject; onOpen: () => void; menu?: MenuEntry[]; focused?: boolean; enter?: boolean }) {
  const actions = useTaskActions(today);
  const swipe = useRef<SwipeActionsHandle>(null);
  const [completing, setCompleting] = useState(false);
  const [sheet, setSheet] = useState(false);
  const overdue = isOverdue(task, today, nowTime);
  const done = task.status === 'done';
  const checklistDone = task.checklist.filter((c) => c.done).length;
  useEffect(() => setCompleting(false), [task.status]);

  const toggle = async (v: boolean) => {
    if (completing) return;
    if (v) haptic('success'); // within the gesture (iOS)
    setCompleting(true);
    await wait(COMPLETE_ANIMATION_MS);
    await actions.setDone(task, v);
  };

  const remove = async () => {
    const el = swipe.current?.element;
    await animateCollapse(el);
    await actions.remove(task);
    // Still mounted (e.g. delete failed): undo the collapse.
    if (el?.isConnected) resetAnimations(el);
  };

  const tray: SwipeTrayAction[] = [
    { key: 'edit', label: t.common.edit, icon: <Pencil size={18} aria-hidden />, tone: 'neutral', onSelect: onOpen },
    ...(canSnooze(task, today) ? [{ key: 'snooze', label: 'Auf morgen', icon: <Sunrise size={18} aria-hidden />, tone: 'warning' as const, onSelect: () => { haptic('light'); void actions.snooze(task); } }] : []),
    { key: 'delete', label: t.common.delete, icon: <Trash2 size={18} aria-hidden />, tone: 'danger', full: true, onSelect: () => void remove() },
  ];

  return (
    <>
      <SwipeActions
        ref={swipe}
        className={`list-row task-row ${done ? 'done' : ''} ${completing ? 'is-completing' : ''}`}
        enter={enter}
        start={{ label: done ? 'Wieder öffnen' : 'Erledigen', icon: <Check size={18} aria-hidden />, tone: done ? 'accent' : 'success', onCommit: () => void toggle(!done) }}
        end={tray}
        onLongPress={menu ? () => setSheet(true) : undefined}
      >
        <input
          type="checkbox"
          className={`checkbox-round prio-${task.priority}`}
          checked={completing ? !done : done}
          aria-label={`${task.title} als ${done ? 'offen' : 'erledigt'} markieren`}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <button type="button" className="row-button" onClick={onOpen}>
          <span className="row-title">{task.title}</span>
          <span className="row-meta">
            {focused && <span className="badge badge-accent"><Star size={11} /> Fokus</span>}
            <PriorityLabel p={task.priority} />
            {task.dueDate && (
              <span className={overdue ? 'overdue' : ''}>
                <CalendarClock size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /> {formatRelativeDay(task.dueDate, today, locale)}{task.dueTime ? `, ${task.dueTime}` : ''}{overdue ? ' · überfällig' : ''}
              </span>
            )}
            {task.seriesId && <span title="Wiederkehrend"><Repeat size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /><span className="sr-only">Wiederkehrend</span></span>}
            {task.checklist.length > 0 && <span><ListChecks size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /> {checklistDone}/{task.checklist.length}</span>}
            {project && <span>{project.name}</span>}
            {task.tags.map((tag) => <span key={tag}>#{tag}</span>)}
          </span>
        </button>
        {menu && <Menu items={menu} size="sm" label={`Aktionen für ${task.title}`} />}
      </SwipeActions>
      {menu && <ActionSheet open={sheet} title={task.title} items={menu} onClose={() => setSheet(false)} />}
    </>
  );
}
