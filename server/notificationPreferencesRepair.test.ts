import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const f = vi.hoisted(() => ({ save: vi.fn(async (id: number, values: unknown) => ({ userId: id, ...(values as object) })) }));
vi.mock('./db', () => ({ upsertNotificationPreferences: f.save }));
vi.mock('./services/scheduleService', () => ({ materializeScheduleRemindersBestEffort: vi.fn() }));
import { notificationsRouter } from './routers/notifications';
const caller = () => notificationsRouter.createCaller({ user: { id: 17 }, req: {}, res: {} } as any);
describe('notification preference form/API repair', () => {
  it('saves the three actual form fields for the authenticated user', async () => {
    const fields = { bookingNotifications: true, messageNotifications: false, reminderNotifications: true };
    const saved = await caller().updatePreferences(fields);
    expect(saved).toMatchObject({ userId: 17, ...fields });
    expect(f.save).toHaveBeenCalledWith(17, fields);
  });
  it('keeps the strict API rejection of obsolete or unknown form fields', async () => {
    await expect(caller().updatePreferences({ bookingReminders: true, marketingUpdates: false } as any)).rejects.toThrow();
  });
  it('uses a typed preference mutation and no unsupported reminder or marketing payload in the form', () => {
    const form = readFileSync('client/src/components/AccountSettings.tsx', 'utf8');
    expect(form).toContain('trpc.notifications.updatePreferences.useMutation()');
    expect(form).toContain('reminderNotifications: notificationSettings.reminderNotifications ?? true');
    expect(form).not.toContain('notificationPrefs.bookingReminders');
    expect(form).not.toContain('marketingUpdates:');
    expect(form).toContain('Email preferences');
  });
});
