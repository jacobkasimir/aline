import { beforeEach, describe, expect, it } from 'vitest';
import { AlineDB, __setDb, db } from '../../db/db';
import { createSeries, createTask } from '../../db/services/tasks';
import { canSnooze, snoozeToTomorrow, tomorrowOf, undoSnooze } from './snooze';

beforeEach(async () => {
  __setDb(new AlineDB(`test-${Math.random()}`));
  await db.open();
});

describe('snooze to tomorrow', () => {
  it('moves the date, keeps the time, and undo restores it', async () => {
    const t = await createTask({ title: 'Anrufen', dueDate: '2026-11-28', dueTime: '09:30' });
    const prev = await snoozeToTomorrow(t.id, '2026-12-02');
    let r = await db.tasks.get(t.id);
    expect(r).toMatchObject({ dueDate: '2026-12-03', dueTime: '09:30' });
    await undoSnooze(t.id, prev);
    r = await db.tasks.get(t.id);
    expect(r).toMatchObject({ dueDate: '2026-11-28', dueTime: '09:30' });
  });

  it('gives undated tasks a date and undo removes it again', async () => {
    const t = await createTask({ title: 'Irgendwann' });
    const prev = await snoozeToTomorrow(t.id, '2026-12-02');
    expect((await db.tasks.get(t.id))!.dueDate).toBe('2026-12-03');
    await undoSnooze(t.id, prev);
    const r = await db.tasks.get(t.id);
    expect(r!.dueDate).toBeUndefined();
    expect(r!.dueTime).toBeUndefined();
  });

  it('detaches a series occurrence, and undo re-attaches it', async () => {
    await createSeries({ title: 'Gießen', rule: { freq: 'daily', interval: 1 }, anchorDate: '2026-12-02' }, '2026-12-02');
    const occ = (await db.tasks.toArray()).find((x) => x.occurrenceDate === '2026-12-02')!;
    const prev = await snoozeToTomorrow(occ.id, '2026-12-02');
    expect((await db.tasks.get(occ.id))!.detached).toBe(true);
    await undoSnooze(occ.id, prev);
    const r = await db.tasks.get(occ.id);
    expect(r!.detached).toBeUndefined();
    expect(r!.dueDate).toBe('2026-12-02');
  });

  it('canSnooze', () => {
    expect(tomorrowOf('2026-12-31')).toBe('2027-01-01');
    expect(canSnooze({ status: 'open', dueDate: '2026-12-02' }, '2026-12-02')).toBe(true);
    expect(canSnooze({ status: 'open', dueDate: '2026-12-03' }, '2026-12-02')).toBe(false);
    expect(canSnooze({ status: 'done', dueDate: undefined }, '2026-12-02')).toBe(false);
  });
});
