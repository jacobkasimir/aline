import { beforeEach, describe, expect, it, vi } from 'vitest';

const ln = vi.hoisted(() => {
  const state = { pending: [] as { id: number; extra?: unknown }[], display: 'granted', exact: 'granted' };
  return {
    state,
    checkPermissions: vi.fn(async () => ({ display: state.display })),
    requestPermissions: vi.fn(async () => ({ display: (state.display = 'granted') })),
    getPending: vi.fn(async () => ({ notifications: state.pending })),
    cancel: vi.fn(async ({ notifications }: { notifications: { id: number }[] }) => {
      const ids = new Set(notifications.map((n) => n.id));
      state.pending = state.pending.filter((p) => !ids.has(p.id));
    }),
    schedule: vi.fn(async ({ notifications }: { notifications: { id: number; extra?: unknown }[] }) => {
      state.pending = [...state.pending.filter((p) => !notifications.some((n) => n.id === p.id)), ...notifications];
      return { notifications: notifications.map((n) => ({ id: n.id })) };
    }),
    checkExactNotificationSetting: vi.fn(async () => ({ exact_alarm: state.exact })),
    getDeliveredNotifications: vi.fn(async () => ({ notifications: [] })),
    removeDeliveredNotificationsById: vi.fn(async () => undefined),
  };
});

vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: ln }));
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => undefined })) } }));
vi.mock('./platform', () => ({ isNative: () => true, platform: () => 'android' }));

import { AlineDB, __setDb, db } from '../db/db';
import { createReminder } from '../db/services/reminders';
import { updateSettings } from '../db/services/settings';
import { handleNotificationAction, nativePermission, requestNativePermission, resyncNow } from './nativeReminders';
import { notificationSupport, requestNotificationPermission, showNotification, isStandalone } from '../app/notifications';
import { ACTION_DONE, ACTION_SNOOZE } from './reminderSchedule';

const future = () => {
  const d = new Date(Date.now() + 3 * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` as const;
};

beforeEach(async () => {
  __setDb(new AlineDB(`test-${Math.random()}`));
  await db.open();
  ln.state.pending = [];
  ln.state.display = 'granted';
  ln.state.exact = 'granted';
  vi.clearAllMocks();
});

describe('native reminder scheduling', () => {
  it('schedules nothing while notifications are disabled in settings', async () => {
    await createReminder({ title: 'A', date: future(), time: '09:00' });
    await resyncNow();
    expect(ln.schedule).not.toHaveBeenCalled();
  });

  it('schedules, keeps, and cancels in step with the database', async () => {
    await updateSettings({ notificationsEnabled: true });
    const r = await createReminder({ title: 'Tabletten', date: future(), time: '09:00', repeat: { freq: 'daily', interval: 1 } });
    await resyncNow();
    expect(ln.state.pending.length).toBeGreaterThan(20);
    const first = ln.schedule.mock.calls[0]![0].notifications[0] as unknown as Record<string, unknown>;
    expect(first).toMatchObject({ title: 'Tabletten', actionTypeId: 'ALINE_REMINDER', channelId: 'reminders', isExactNotification: true });

    ln.schedule.mockClear();
    await resyncNow();
    expect(ln.schedule).not.toHaveBeenCalled(); // idempotent

    await handleNotificationAction({ actionId: ACTION_DONE, notification: { id: 1, title: '', body: '', extra: { reminderId: r.id } } });
    expect((await db.reminders.get(r.id))!.occurrenceDate > r.occurrenceDate).toBe(true);

    await db.reminders.delete(r.id);
    await resyncNow();
    expect(ln.state.pending).toEqual([]);
  });

  it('falls back to inexact alarms without prompting when exact alarms are not allowed', async () => {
    ln.state.exact = 'denied';
    await updateSettings({ notificationsEnabled: true });
    await createReminder({ title: 'A', date: future(), time: '09:00' });
    await resyncNow();
    expect((ln.schedule.mock.calls[0]![0].notifications[0] as unknown as { isExactNotification: boolean }).isExactNotification).toBe(false);
  });

  it('cancels everything when the OS permission is revoked', async () => {
    await updateSettings({ notificationsEnabled: true });
    await createReminder({ title: 'A', date: future(), time: '09:00' });
    await resyncNow();
    expect(ln.state.pending).toHaveLength(1);
    ln.state.display = 'denied';
    await resyncNow();
    expect(ln.state.pending).toEqual([]);
    expect(nativePermission()).toBe('denied');
  });

  it('snoozes from the notification action', async () => {
    const r = await createReminder({ title: 'A', date: future(), time: '09:00' });
    const before = Date.now();
    await handleNotificationAction({ actionId: ACTION_SNOOZE, notification: { id: 7, title: '', body: '', extra: { reminderId: r.id } } });
    const s = (await db.reminders.get(r.id))!;
    expect(s.snoozedUntil).toBeGreaterThanOrEqual(before + 10 * 60_000);
    expect(ln.removeDeliveredNotificationsById).toHaveBeenCalledWith({ ids: [7] });
  });

  it('opens the linked screen on tap', async () => {
    await handleNotificationAction({ actionId: 'tap', notification: { id: 7, title: '', body: '', extra: { reminderId: 'x', url: '/tasks?task=t1' } } });
    expect(window.location.pathname + window.location.search).toBe('/tasks?task=t1');
  });
});

describe('notification permission API on native', () => {
  it('reports and requests the native permission', async () => {
    ln.state.display = 'prompt';
    await resyncNow();
    expect(notificationSupport()).toBe('default');
    expect(await requestNotificationPermission()).toBe('granted');
    expect(await requestNativePermission()).toBe('granted');
    expect(notificationSupport()).toBe('granted');
    expect(await showNotification('t', 'b', '/', 'x')).toBe(false);
    expect(isStandalone()).toBe(true);
  });
});
