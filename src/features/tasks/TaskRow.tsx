import { haptic } from '../../app/haptics';
import { CalendarClock, Repeat, ListChecks, Star } from 'lucide-react';
import type { Task, TaskProject } from '../../db/types';
import { formatRelativeDay } from '../../domain/dates';
import { isOverdue } from '../../domain/tasks';
import { setTaskStatus } from '../../db/services/tasks';
import { t } from '../../i18n/de';
import { useToast } from '../../ui/Toast';
import { Menu, type MenuEntry } from '../../ui/Menu';

export function PriorityLabel({ p }: { p: Task['priority'] }) {
  if (p === 'medium') return null;
  return <span className={`prio prio-${p}`}>{p === 'urgent' ? '!!' : p === 'high' ? '!' : '↓'} {t.priority[p]}</span>;
}

export function TaskRow({ task, today, nowTime, locale, project, onOpen, menu, focused }: { task: Task; today: string; nowTime: string; locale: string; project?: TaskProject; onOpen: () => void; menu?: MenuEntry[]; focused?: boolean }) {
  const toast = useToast();
  const overdue = isOverdue(task, today, nowTime);
  const done = task.status === 'done';
  const checklistDone = task.checklist.filter((c) => c.done).length;
  return (
    <li className={`list-row ${done ? 'done' : ''}`}>
      <input
        type="checkbox"
        className={`checkbox-round prio-${task.priority}`}
        checked={done}
        aria-label={`${task.title} als ${done ? 'offen' : 'erledigt'} markieren`}
        onChange={async (e) => {
          const v = e.target.checked;
          if (v) haptic('success'); // within the gesture (iOS)
          await setTaskStatus(task.id, v);
          if (v) toast(`„${task.title}“ erledigt`, { undo: () => setTaskStatus(task.id, false) });
        }}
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
    </li>
  );
}
