import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { applyFollowEffect } from '../../src/server/followEffects';
import { groupNoticeTargets } from '../../src/shared/notificationInbox';
import type { FollowInput } from '../../src/shared/followRules';
import { createTestServer } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server?.close());

const event = { key: 'wire:123', at: Date.parse('2026-12-14T11:10:00Z'), title: 'تغطية المؤتمر', link: '/wires/123' };
const now = event.at + 10_000;
const actor = (id: string) => buildAuthContext(server.db, server.db.getRow('users', id)!.d, 'follow');
const rule: FollowInput = {
  action: 'notify', trigger: 'keyword', condition: 'المؤتمر', stationId: '', scope: 'team',
  sourceId: 'agency', recipientId: 'usr-6', name: 'تغطية الوكالات',
};

it('notifies or suggests a review without creating tasks and preserves read and dismissed state on retries', () => {
  const { db } = server;
  const owner = actor('usr-1'), user = actor(rule.recipientId);
  for (const action of ['notify', 'suggest'] as const) {
    const id = 'follow-' + action;
    const run = () => db.transaction(() => applyFollowEffect(db, owner, user, { ...rule, action }, event, id, now));
    run();
    const notice = db.getRow('notifications', id)!;
    expect(notice.d).toMatchObject({ userId: user.user.id, senderId: owner.user.id, message: event.title,
      linkUrl: event.link, createdAt: new Date(now).toISOString(), isRead: false });
    expect(notice.d.title).toContain(action === 'notify' ? 'متابعة' : 'للمراجعة');
    expect(db.getRow('tasks', id)).toBeNull();
    expect(db.getRow('personalTasks', id)).toBeNull();
    db.writeRow('notifications', id, { ...notice.d, isRead: true }, notice.p, user.user.id);
    run();
    expect(db.getRow('notifications', id)?.d.isRead).toBe(true);
    db.deleteRow('notifications', id, user.user.id);
    run();
    expect(db.getRow('notifications', id)).toBeNull();
  }
});

it('groups five delivered notices in a shift while preserving the urgent delivery', () => {
  const { db } = server;
  const owner = actor('usr-1'), user = actor(rule.recipientId);
  const notices = Array.from({ length: 6 }, (_, i) => {
    const id = 'shift-follow-' + i;
    db.transaction(() => applyFollowEffect(db, owner, user, rule, {
      ...event, key: 'wire:' + i, link: '/wires/' + i, urgent: i === 5,
    }, id, now));
    return db.getRow('notifications', id)!.d;
  });
  const groups = groupNoticeTargets(notices, n => n.linkUrl || null, [{ start: now - 1, end: now + 10 }]);
  expect(groups.map(g => g.length)).toEqual([5, 1]);
  expect(groups[1][0]).toMatchObject({ urgent: true, linkUrl: '/wires/5', title: expect.stringContaining(rule.name) });
});

it('assigns via sync, creates one assignment notice and rolls back both on an outer transaction failure', () => {
  const { db } = server;
  const owner = actor('usr-1'), user = actor(rule.recipientId);
  const id = 'follow-assigned';
  const run = () => applyFollowEffect(db, owner, user, { ...rule, action: 'task', stationId: 'gaza' }, event, id, now);
  const notices = () => db.listCollection('notifications').filter(row => row.d.linkUrl === '/tasks/' + id);
  expect(() => db.transaction(() => { run(); throw new Error('rollback'); })).toThrow('rollback');
  expect(db.getRow('tasks', id)).toBeNull();
  expect(notices()).toHaveLength(0);
  db.transaction(run);
  const task = db.getRow('tasks', id)!;
  expect(task.d).toMatchObject({ title: event.title, description: event.link, assigneeId: user.user.id,
    assigneeName: user.user.fullName, creatorId: owner.user.id, stationId: 'gaza', status: 'TODO' });
  db.transaction(run);
  expect(db.getRow('tasks', id)?.v).toBe(task.v);
  expect(notices()).toHaveLength(1);
});

it('prepares personal tasks for the owner and never turns a reply delay into a deadline', () => {
  const { db } = server;
  const owner = actor('usr-1');
  const id = 'follow-private';
  const run = () => db.transaction(() => applyFollowEffect(db, owner, owner, {
    ...rule, trigger: 'reply', scope: 'personal', action: 'personalTask', recipientId: owner.user.id, minutes: 30,
  }, { ...event, title: 'س'.repeat(200) }, id, now));
  run();
  const task = db.getRow('personalTasks', id)!;
  expect(task.d).toMatchObject({ title: 'س'.repeat(160), ownerId: owner.user.id, notes: event.link, completed: false,
    dueAt: null, reminderAt: null, reminderSentFor: null });
  run();
  expect(db.getRow('personalTasks', id)?.v).toBe(task.v);
  expect(db.getRow('tasks', id)).toBeNull();
});

it('fails safely on a missing permission, required field, invalid link or disabled private tasks', () => {
  const { db } = server;
  const editor = actor('usr-1'), worker = actor('usr-6');
  const id = 'follow-rejected';
  const reject = (owner: typeof editor, action: FollowInput['action'], link = event.link) => {
    expect(() => db.transaction(() => applyFollowEffect(db, owner, worker, { ...rule, action },
      { ...event, link }, id, now))).toThrow('تعذّر تنفيذ إجراء المتابعة');
  };
  reject(editor, 'notify', 'https://example.invalid');
  reject({ ...editor, can: () => false, departmentTaskMembers: undefined }, 'task');
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { personalTasks: { mode: 'disabled' } },
    taskCustomFields: [{ id: 'required', label: 'مطلوب', kind: 'text', requiredOnCreate: true }] }, settings.p, null);
  reject(actor('usr-1'), 'personalTask');
  reject(actor('usr-1'), 'task');
  expect(db.getRow('tasks', id)).toBeNull();
  expect(db.getRow('personalTasks', id)).toBeNull();
  expect(db.getRow('notifications', id)).toBeNull();
});
