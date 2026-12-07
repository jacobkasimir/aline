import { z } from 'zod';
import { createOp, deleteOp } from '../ops.ts';
import { newLink, type ItemRef } from '../records.ts';
import { ToolError } from '../store.ts';
import { need, opId } from './common.ts';
import { defineTool } from './types.ts';

const ref = z.object({ type: z.enum(['note', 'task', 'habit']), id: z.string() });
const TABLES = { note: 'notes', task: 'tasks', habit: 'habits' } as const;

export const linkTools = [
  defineTool({
    name: 'link_items',
    title: 'Link items',
    description:
      'Links two existing items (note, task or habit) so the app shows them as related. Both must exist. Linking an already linked pair is not an error. Returns the link id (for unlink_items).',
    input: { from: ref, to: ref },
    async run(a, store) {
      const from: ItemRef = a.from;
      const to: ItemRef = a.to;
      if (from.type === to.type && from.id === to.id) throw new ToolError('can not link an item with itself');
      await need(store, TABLES[from.type], from.id, from.type);
      await need(store, TABLES[to.type], to.id, to.type);
      const now = store.now();
      const link = newLink(from, to, now);
      const id = link.id as string;
      if (!(await store.get('links', id))) await store.push([createOp('links', id, link, opId(store), now)]);
      return { id };
    },
  }),

  defineTool({
    name: 'unlink_items',
    title: 'Unlink items',
    description: 'Removes a link by its id (from link_items or from the links of get_note / get_task).',
    input: { id: z.string() },
    annotations: { destructiveHint: true },
    async run({ id }, store) {
      const cur = await need(store, 'links', id, 'link');
      await store.push([deleteOp('links', cur, opId(store), store.now())]);
      return { id, deleted: true };
    },
  }),
];
