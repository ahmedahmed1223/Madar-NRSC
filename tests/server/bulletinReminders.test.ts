import { expect, it } from 'vitest';
import { createTestServer } from '../helpers';
import { sendBulletinReminders } from '../../src/server/bulletinReminders';
import { editorialDefaultsError } from '../../src/shared/editorialDefaults';

it('only reminds the eligible editor once for the current station slot across midnight and retries', async () => {
  const server = await createTestServer();
  const { db } = server;
  try {
    const now = Date.parse('2030-01-01T20:59Z'); // Istanbul 23:59
    const settings = db.getRow('settings', 'singleton')!;
    const editor = db.getRow('users', 'usr-1')!;
    db.writeRow('users', editor.id, { ...editor.d, stationId: 'gaza' }, editor.p, null);
    const show = { id: 'reminder-1', title: 'ليلة', date: '2030-01-02', startTime: '00:04',
      stationId: 'gaza', editorId: editor.id, status: 'PLANNING' };
    const save = (patch: Record<string, unknown>) => db.writeRow('bulletins', show.id, { ...show, ...patch }, 1, null);
    save({});
    expect(sendBulletinReminders(db, now)).toBe(0);
    const configure = (minutes: number) => db.writeRow('settings', settings.id, { ...settings.d,
      defaultTimezone: 'Europe/Istanbul', editorialByStation: { gaza: { bulletinReminderMinutes: minutes },
        beirut: { bulletinReminderMinutes: minutes } } }, settings.p, null);
    configure(5);
    save({ stationId: 'beirut' });
    expect(sendBulletinReminders(db, now)).toBe(0);
    save({ startTime: '00:14' });
    expect(sendBulletinReminders(db, now)).toBe(0);
    save({});
    expect(sendBulletinReminders(db, now)).toBe(1);
    expect(sendBulletinReminders(db, now + 60000)).toBe(0);
    const notices = db.listCollection('notifications').filter(n => n.d.linkUrl?.includes(show.id));
    expect(notices).toHaveLength(1);
    expect(notices[0].d).toMatchObject({ userId: editor.id, linkUrl: '/bulletins/reminder-1#bulletin-readiness' });
    save({ startTime: '00:05', status: 'DONE' });
    expect(sendBulletinReminders(db, now + 60000)).toBe(0);
    save({ startTime: '00:05' });
    const story = { id: 'story-1', bulletinId: show.id, status: 'APPROVED' };
    db.writeRow('bulletinStories', story.id, story, 1, null);
    expect(sendBulletinReminders(db, now + 60000)).toBe(0);
    db.writeRow('bulletinStories', story.id, { ...story, status: 'DRAFT' }, 1, null);
    configure(0);
    expect(sendBulletinReminders(db, now + 60000)).toBe(0);
    configure(5);
    expect(sendBulletinReminders(db, now + 60000)).toBe(1);
    expect(sendBulletinReminders(db, now + 60000)).toBe(0);
    expect(editorialDefaultsError({ bulletinReminderMinutes: 121 })).toBeTruthy();
  } finally { server.close(); }
});
