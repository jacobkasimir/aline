import { beforeEach, describe, expect, it } from 'vitest';
import { createOp } from '../../supabase/functions/mcp/lib/ops.ts';
import { habitLogId } from '../../supabase/functions/mcp/lib/records.ts';
import { ToolError } from '../../supabase/functions/mcp/lib/store.ts';
import { habitTools } from '../../supabase/functions/mcp/lib/tools/habits.ts';
import { createEnv, type Env } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await createEnv(habitTools);
}, 60_000);

const habit = (id: string, extra: Record<string, unknown> = {}) =>
  env.seed('habits', id, {
    name: `H ${id}`, description: '', groupId: null, icon: '✓', startDate: '2026-01-01', trackingType: 'binary', metrics: [],
    versions: [{ effectiveFrom: '2026-01-01', schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' }],
    pauses: [], order: 1, archived: false, milestones: [], ...extra,
  });
const twoMetrics = { trackingType: 'numeric', metrics: [
  { id: 'm1', name: 'Seiten', kind: 'number', countsForCompletion: true },
  { id: 'm2', name: 'Minuten', kind: 'number', countsForCompletion: false },
] };

describe('log_habit', () => {
  it('binary creates day log with logId', async () => {
    await habit('h1');
    await env.call('log_habit', { habitId: 'h1', date: '2026-12-07', completed: true, note: 'gut' });
    const log = (await env.store.get('habitLogs', habitLogId('h1', 'day', '2026-12-07')))!.data;
    expect(log).toMatchObject({ id: 'h1|day|2026-12-07', habitId: 'h1', kind: 'day', date: '2026-12-07', completed: true, note: 'gut', values: {} });
    expect(typeof log.updatedAt).toBe('number');
    const list = (await env.call('list_habits', { date: '2026-12-07' })) as { id: string; completed: boolean; note: string }[];
    expect(list).toEqual([expect.objectContaining({ id: 'h1', completed: true, note: 'gut' })]);
  });

  it('numeric merges values', async () => {
    await habit('h2', twoMetrics);
    await env.call('log_habit', { habitId: 'h2', date: '2026-12-07', values: { Seiten: 10 } });
    await env.call('log_habit', { habitId: 'h2', date: '2026-12-07', values: { Minuten: 5 } });
    const log = (await env.store.get('habitLogs', 'h2|day|2026-12-07'))!.data;
    expect(log.values).toEqual({ m1: 10, m2: 5 });
    await env.call('log_habit', { habitId: 'h2', date: '2026-12-07', values: { m1: 12 } });
    expect((await env.store.get('habitLogs', 'h2|day|2026-12-07'))!.data.values).toEqual({ m1: 12, m2: 5 });
    const [h] = (await env.call('list_habits', { date: '2026-12-07' })) as { values: unknown }[];
    expect(h!.values).toEqual({ Seiten: 12, Minuten: 5 });
  });

  it('unknown metric fails', async () => {
    await habit('h2', twoMetrics);
    await expect(env.call('log_habit', { habitId: 'h2', date: '2026-12-07', values: { Kaffee: 1 } })).rejects.toThrow(ToolError);
    await expect(env.call('log_habit', { habitId: 'nope', date: '2026-12-07', completed: true })).rejects.toThrow('habit not found: nope');
    await expect(env.call('log_habit', { habitId: 'h2', date: '2026-12-07', values: { Seiten: -1 } })).rejects.toThrow(ToolError);
  });
});

describe('create_habit', () => {
  it('weekdays version', async () => {
    const { id } = (await env.call('create_habit', { name: 'Laufen', kind: 'check', schedule: { type: 'weekdays', days: [0, 2, 4] }, startDate: '2026-12-01' })) as { id: string };
    const h = (await env.store.get('habits', id))!.data;
    expect(h).toMatchObject({ name: 'Laufen', trackingType: 'binary', startDate: '2026-12-01' });
    expect(h.versions).toEqual([expect.objectContaining({ effectiveFrom: '2026-12-01', schedule: { kind: 'weekdays', days: [0, 2, 4] } })]);
  });

  it('number needs unit; timesPerWeek; bad days', async () => {
    await expect(env.call('create_habit', { name: 'Lesen', kind: 'number', schedule: { type: 'daily' }, startDate: '2026-12-01' })).rejects.toThrow(ToolError);
    await expect(env.call('create_habit', { name: 'X', kind: 'check', schedule: { type: 'weekdays', days: [7] }, startDate: '2026-12-01' })).rejects.toThrow();
    await expect(env.call('create_habit', { name: ' ', kind: 'check', schedule: { type: 'daily' }, startDate: '2026-12-01' })).rejects.toThrow(ToolError);
    const { id } = (await env.call('create_habit', { name: 'Lesen', kind: 'number', unit: 'Seiten', target: 20, schedule: { type: 'timesPerWeek', times: 3 }, startDate: '2026-12-01' })) as { id: string };
    const h = (await env.store.get('habits', id))!.data;
    expect(h.trackingType).toBe('numeric');
    const m = (h.metrics as { id: string }[])[0]!;
    expect(h.versions).toEqual([expect.objectContaining({ schedule: { kind: 'timesPerWeek', times: 3 }, targets: { [m.id]: 20 } })]);
  });
});

describe('update_habit / delete_habit', () => {
  it('updates fields and archives', async () => {
    await habit('h1');
    await env.call('update_habit', { id: 'h1', name: ' Neu ', archived: true });
    expect((await env.store.get('habits', 'h1'))!.data).toMatchObject({ name: 'Neu', archived: true });
    await expect(env.call('update_habit', { id: 'h1', groupId: 'nope' })).rejects.toThrow('habit group not found: nope');
  });

  it('delete_habit removes logs', async () => {
    await habit('h1');
    await habit('h2');
    await env.seed('habitLogs', 'h1|day|2026-12-01', { habitId: 'h1', kind: 'day', date: '2026-12-01', completed: true, values: {} });
    await env.seed('habitLogs', 'h2|day|2026-12-01', { habitId: 'h2', kind: 'day', date: '2026-12-01', completed: true, values: {} });
    await env.seed('notes', 'n1', { title: 'N', folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {} });
    await env.seed('links', 'l1', { from: { type: 'note', id: 'n1' }, to: { type: 'habit', id: 'h1' }, fromKey: 'note:n1', toKey: 'habit:h1', createdAt: 1 });
    await env.call('delete_habit', { id: 'h1' });
    expect(await env.store.get('habits', 'h1')).toBeNull();
    expect(await env.store.get('habitLogs', 'h1|day|2026-12-01')).toBeNull();
    expect(await env.store.get('links', 'l1')).toBeNull();
    expect(await env.store.get('habitLogs', 'h2|day|2026-12-01')).not.toBeNull();
  });
});

describe('blank names, outcomes, delete order', () => {
  it('blank names fail with a ToolError', async () => {
    await habit('h1');
    await expect(env.call('update_habit', { id: 'h1', name: '  ' })).rejects.toThrow(new ToolError('name must not be empty'));
  });

  it('log_habit completed:true clears an outcome override like the app', async () => {
    await habit('h1');
    const id = habitLogId('h1', 'day', '2026-12-07');
    await env.seed('habitLogs', id, { habitId: 'h1', kind: 'day', date: '2026-12-07', outcome: 'failed', values: {} });
    await env.call('log_habit', { habitId: 'h1', date: '2026-12-07', completed: true });
    const log = (await env.store.get('habitLogs', id))!.data;
    expect(log.completed).toBe(true);
    expect(log.outcome).toBeUndefined();
    const list = (await env.call('list_habits', { date: '2026-12-07' })) as { id: string; completed: boolean }[];
    expect(list.find((h) => h.id === 'h1')!.completed).toBe(true);
  });

  it('log_habit completed:false keeps a skipped outcome, clears done', async () => {
    await habit('h1');
    const a = habitLogId('h1', 'day', '2026-12-07');
    const b = habitLogId('h1', 'day', '2026-12-08');
    await env.seed('habitLogs', a, { habitId: 'h1', kind: 'day', date: '2026-12-07', outcome: 'skipped', completed: true, values: {} });
    await env.seed('habitLogs', b, { habitId: 'h1', kind: 'day', date: '2026-12-08', outcome: 'done', values: {} });
    await env.call('log_habit', { habitId: 'h1', date: '2026-12-07', completed: false });
    await env.call('log_habit', { habitId: 'h1', date: '2026-12-08', completed: false });
    expect((await env.store.get('habitLogs', a))!.data.outcome).toBe('skipped');
    expect((await env.store.get('habitLogs', b))!.data.outcome).toBeUndefined();
  });

  it('delete_habit with more than 200 logs sends the habit delete last', async () => {
    await habit('h1');
    const logOp = (i: number) => {
      const id = `h1|day|x${String(i).padStart(4, '0')}`;
      return createOp('habitLogs', id, { id, habitId: 'h1', kind: 'day', date: '2026-01-01', completed: true, values: {}, createdAt: 1, updatedAt: 1 }, `app-log-${String(i).padStart(4, '0')}`, 1);
    };
    await env.appPush(Array.from({ length: 120 }, (_, i) => logOp(i)));
    await env.appPush(Array.from({ length: 120 }, (_, i) => logOp(i + 120)));
    const sent: string[] = [];
    const push = env.store.push.bind(env.store);
    env.store.push = async (ops) => (sent.push(...ops.map((o) => o.table)), push(ops));
    const res = (await env.call('delete_habit', { id: 'h1' })) as { removedLogs: number };
    expect(res.removedLogs).toBe(240);
    expect(sent).toHaveLength(241);
    expect(sent.at(-1)).toBe('habits');
    expect(sent.indexOf('habits')).toBe(240);
    expect(await env.store.get('habits', 'h1')).toBeNull();
  });
});
