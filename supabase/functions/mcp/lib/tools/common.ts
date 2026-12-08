/** Helpers shared by the tool modules. */
import type { Entity } from '../ops.ts';
import { ToolError, type Store } from '../store.ts';
import type { SyncTable } from '../../../../../shared/sync/schema.ts';
import type { SyncOp } from '../../../../../shared/sync/protocol.ts';

export const opId = (store: Store) => `mcp-${store.newId()}`;
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Reads a live entity or throws `<what> not found: <id>`. */
export async function need(store: Store, table: SyncTable, id: string, what: string): Promise<Entity> {
  const e = await store.get(table, id);
  if (!e) throw new ToolError(`${what} not found: ${id}`);
  return e;
}

/** The items linked with `type:id`, with direction and title (null if the other side is gone). */
export async function linksOf(store: Store, type: 'note' | 'task' | 'habit', id: string) {
  const key = `${type}:${id}`;
  const [links, notes, tasks, habits] = await Promise.all([store.list('links'), store.list('notes'), store.list('tasks'), store.list('habits')]);
  const titles = new Map<string, string>();
  for (const n of notes) titles.set(`note:${n.id}`, str(n.data.title));
  for (const t of tasks) titles.set(`task:${t.id}`, str(t.data.title));
  for (const h of habits) titles.set(`habit:${h.id}`, str(h.data.name));
  return links.flatMap((l) => {
    const outgoing = l.data.fromKey === key;
    if (!outgoing && l.data.toKey !== key) return [];
    const other = (outgoing ? l.data.to : l.data.from) as { type: string; id: string } | undefined;
    return other ? [{ direction: outgoing ? 'outgoing' : 'incoming', type: other.type, id: other.id, title: titles.get(`${other.type}:${other.id}`) ?? null }] : [];
  });
}

/** Trimmed text that must not be empty (as the app's own forms require). */
export function required(v: string, what: string): string {
  const t = v.trim();
  if (!t) throw new ToolError(`${what} must not be empty`);
  return t;
}

export const CONFLICT_HINT =
  'The change conflicts with an edit made in the app; the user can resolve it in Aline under Einstellungen → Konto & Synchronisierung → Konflikte.';

/** Pushes the ops of one update and reports whether the server stored any of them as a conflict. */
export async function pushChange(store: Store, ops: SyncOp[]): Promise<{ changed: true; conflict?: true; hint?: string }> {
  const results = await store.push(ops);
  return results.some((r) => r.status === 'conflict') ? { changed: true, conflict: true, hint: CONFLICT_HINT } : { changed: true };
}
