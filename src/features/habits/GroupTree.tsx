import { useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderPlus, Layers } from 'lucide-react';
import type { HabitGroup } from '../../db/types';
import { createGroup, deleteGroup, moveGroup, reorderSibling, updateGroup, wouldCycle } from '../../db/services/habits';
import { Menu } from '../../ui/Menu';
import { PromptDialog } from '../../ui/PromptDialog';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { childrenOf, groupPath } from './groups';

export function GroupTree({ groups, selected, onSelect, showArchived, counts }: { groups: HabitGroup[]; selected: string | null; onSelect: (id: string | null) => void; showArchived: boolean; counts: Map<string, number> }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [creating, setCreating] = useState<{ parent: string | null } | null>(null);
  const [renaming, setRenaming] = useState<HabitGroup | null>(null);
  const [moving, setMoving] = useState<HabitGroup | null>(null);
  const visible = groups.filter((g) => showArchived || !g.archived);

  const render = (parent: string | null, depth: number) => {
    const kids = childrenOf(visible, parent);
    if (!kids.length) return null;
    return (
      <ul className="tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Gewohnheitsgruppen' : undefined}>
        {kids.map((g, i) => {
          const hasKids = visible.some((x) => x.parentId === g.id);
          return (
            <li key={g.id} role="treeitem" aria-expanded={hasKids ? !g.collapsed : undefined} aria-selected={selected === g.id}>
              <div className="tree-item" aria-current={selected === g.id ? 'true' : undefined}>
                {hasKids ? (
                  <button type="button" className="tree-toggle" aria-label={g.collapsed ? `${g.name} aufklappen` : `${g.name} zuklappen`} onClick={() => updateGroup(g.id, { collapsed: !g.collapsed })}>{g.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button>
                ) : <span style={{ width: 22 }} />}
                <button type="button" className="tree-link" onClick={() => onSelect(g.id)}><Folder size={15} color="var(--text-tertiary)" /><span>{g.name}</span>{g.archived && <span className="badge">{t.common.archived}</span>}</button>
                {counts.get(g.id) ? <span className="badge">{counts.get(g.id)}</span> : null}
                <span className="tree-actions">
                  <Menu size="sm" label={`Aktionen für Gruppe ${g.name}`} items={[
                    { label: 'Untergruppe anlegen', onSelect: () => setCreating({ parent: g.id }) },
                    { label: t.common.rename, onSelect: () => setRenaming(g) },
                    { label: `${t.common.move} …`, onSelect: () => setMoving(g) },
                    { label: t.common.moveUp, disabled: i === 0, onSelect: () => reorderSibling('habitGroups', kids, g.id, -1) },
                    { label: t.common.moveDown, disabled: i === kids.length - 1, onSelect: () => reorderSibling('habitGroups', kids, g.id, 1) },
                    { label: g.archived ? t.common.unarchive : t.common.archive, onSelect: () => updateGroup(g.id, { archived: !g.archived }) },
                    { separator: true },
                    { label: `${t.common.delete} …`, danger: true, onSelect: async () => {
                      const parent = groupPath(groups, g.parentId).map((x) => x.name).join(' › ') || 'die oberste Ebene';
                      if (await confirm({ title: `Gruppe „${g.name}“ löschen?`, body: `Gewohnheiten und Untergruppen werden nicht gelöscht, sondern nach ${parent} verschoben.`, confirmLabel: 'Gruppe löschen', danger: true })) {
                        await deleteGroup(g.id);
                        if (selected === g.id) onSelect(null);
                        toast('Gruppe gelöscht');
                      }
                    } },
                  ]} />
                </span>
              </div>
              {!g.collapsed && render(g.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="stack-sm">
      <div className="tree-item" aria-current={selected === null ? 'true' : undefined}>
        <span style={{ width: 22 }} />
        <button type="button" className="tree-link" onClick={() => onSelect(null)}><Layers size={15} color="var(--text-tertiary)" /><span>Alle Gewohnheiten</span></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Neue Gruppe" onClick={() => setCreating({ parent: null })}><FolderPlus size={15} /></button>
      </div>
      {render(null, 0)}
      {groups.length === 0 && <p className="small muted" style={{ padding: '0 8px' }}>Gruppen wie „Gesundheit“ oder „Lernen“ halten Ordnung — mit beliebig vielen Untergruppen.</p>}
      <PromptDialog open={!!creating} title={creating?.parent ? 'Neue Untergruppe' : 'Neue Gruppe'} label={t.common.name} confirmLabel={t.common.create} onClose={() => setCreating(null)} onSubmit={async (n) => { await createGroup(n, creating?.parent ?? null); }} />
      <PromptDialog open={!!renaming} title="Gruppe umbenennen" label={t.common.name} initial={renaming?.name} onClose={() => setRenaming(null)} onSubmit={(n) => updateGroup(renaming!.id, { name: n })} />
      {moving && (
        <Dialog open onClose={() => setMoving(null)} title={`„${moving.name}“ verschieben`}>
          <p className="small muted">Wähle die neue übergeordnete Gruppe. Eine Gruppe kann nicht in sich selbst oder eine ihrer Untergruppen verschoben werden.</p>
          <ul className="list card card-flush">
            <li className="list-row clickable"><button type="button" className="row-button" disabled={moving.parentId === null} onClick={async () => { await moveGroup(moving.id, null); setMoving(null); }}><span className="row-title">{t.common.topLevel}</span></button></li>
            {groups.filter((g) => !wouldCycle(groups, moving.id, g.id) && g.id !== moving.parentId).map((g) => (
              <li key={g.id} className="list-row clickable"><button type="button" className="row-button" onClick={async () => { try { await moveGroup(moving.id, g.id); setMoving(null); } catch (e) { toast((e as Error).message, { kind: 'error' }); } }}><span className="row-title">{groupPath(groups, g.id).map((x) => x.name).join(' › ')}</span></button></li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
