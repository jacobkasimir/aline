import { beforeEach, describe, expect, it } from 'vitest';
import { AlineDB, __setDb, db } from '../db';
import { createTask, deleteTasks, setTaskStatus } from './tasks';
import { getDay, setFocus, setIntention, setMainTask } from './settings';

const D = '2026-12-02';

beforeEach(async () => {
  __setDb(new AlineDB(`test-${Math.random()}`));
  await db.open();
});

describe('main task of the day', () => {
  it('sets and clears the main task without storing undefined', async () => {
    const t = await createTask({ title: 'Steuererklärung' });
    await setMainTask(D, t.id);
    expect((await getDay(D)).mainTaskId).toBe(t.id);
    await setMainTask(D, null);
    const stored = await db.days.get(D);
    expect(stored).toBeDefined();
    expect('mainTaskId' in stored!).toBe(false);
    expect(stored!.focusTaskIds).toEqual([]);
  });

  it('choosing a task replaces the intention text and keeps the focus list', async () => {
    const a = await createTask({ title: 'A' });
    const b = await createTask({ title: 'B' });
    await setIntention(D, '  Ruhig bleiben ');
    await setFocus(D, [a.id]);
    expect((await getDay(D)).intention).toBe('Ruhig bleiben');
    await setMainTask(D, b.id);
    expect(await getDay(D)).toMatchObject({ intention: '', mainTaskId: b.id, focusTaskIds: [a.id] });
  });

  it('writing an intention replaces the main task; clearing text keeps it', async () => {
    const t = await createTask({ title: 'A' });
    await setMainTask(D, t.id);
    await setIntention(D, '   ');
    expect((await getDay(D)).mainTaskId).toBe(t.id);
    await setIntention(D, 'Fokus halten');
    const d = await getDay(D);
    expect(d.intention).toBe('Fokus halten');
    expect(d.mainTaskId).toBeUndefined();
  });

  it('limits the intention to 200 characters', async () => {
    await setIntention(D, 'x'.repeat(300));
    expect((await getDay(D)).intention).toHaveLength(200);
  });

  it('bumps updatedAt (sync) and keeps the id when the task is completed or deleted', async () => {
    const t = await createTask({ title: 'A' });
    await setMainTask(D, t.id);
    const first = (await getDay(D)).updatedAt;
    expect(first).toBeGreaterThan(0);
    await setTaskStatus(t.id, true);
    expect((await getDay(D)).mainTaskId).toBe(t.id);
    await deleteTasks([t.id]);
    // The reference stays; the UI shows a "task no longer exists" hint (see resolveHero).
    expect((await getDay(D)).mainTaskId).toBe(t.id);
    expect(await db.tasks.get(t.id)).toBeUndefined();
  });
});
