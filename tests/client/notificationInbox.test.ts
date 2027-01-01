import { describe, expect, it } from 'vitest';
import type { AppNotification } from '../../src/types';
import { groupNoticeTargets, groupNotifications, notificationInboxPath, notificationSnoozeKey, readNotificationSnoozes, SNOOZE_MS, workflowHistoryTitle } from '../../src/shared/notificationInbox';
import { requiresNotificationAcknowledgment } from '../../src/shared/notifications';

const notice = (id: string, changes: Partial<AppNotification> = {}): AppNotification => ({
  id, userId: 'a', title: id, message: '', type: 'SYSTEM', category: 'news',
  isRead: false, createdAt: '2026-11-20T10:00:00Z', ...changes,
});

describe('notification inbox', () => {
  it('counts one canonical event after reconnect, without merging distinct messages about the same target', () => {
    const a = notice('a', { linkUrl: '/news/n1' });
    const b = notice('b', { linkUrl: a.linkUrl });
    const inbox = groupNotifications([a, b, { ...a }, notice('b', { userId: 'other' })], 'a', {}, 100);
    expect(inbox.unreadCount).toBe(2);
    expect(inbox.groups.flatMap(group => group.items)).toEqual([a, b]);
  });
  it('combines ordinary matches in the same shift while keeping urgent matches separate', () => {
    const items = Array.from({ length: 6 }, (_, i) => notice(String(i), { title: 'متابعة — الأخبار', urgent: i === 5 }));
    const start = Date.parse(items[0].createdAt);
    expect(groupNoticeTargets(items, () => null, [{ start, end: start + 1000 }]).map(row => row.length)).toEqual([5, 1]);
  });
  it('keeps resolved reviews as history without nagging, claiming a read, or masking a newer review', () => {
    const done = notice('done', { category: 'assignment', actionKind: 'card-review', urgent: true, resolvedAt: '2026-12-15T12:00:00Z' });
    const story = notice('story', { category: 'bulletin', actionKind: 'story-review', title: 'قصة بانتظار اعتمادك: الختام', resolvedAt: done.resolvedAt });
    const active = notice('active', { category: 'bulletin', actionKind: 'story-review' });
    const inbox = groupNotifications([done, active, story], 'a', { story: 200 }, 100);
    expect(inbox.groups).toEqual([{ id: 'bulletin', items: [active] }, { id: 'resolved', items: [done, story] }]);
    expect(inbox.unreadCount).toBe(1);
    expect(inbox.unreadUrgent).toBe(false);
    expect(inbox.snoozed).toEqual([]);
    expect(requiresNotificationAcknowledgment(done)).toBe(false);
    expect(done.isRead).toBe(false);
    expect(workflowHistoryTitle(story)).toBe('مراجعة القصة: الختام');
    expect(workflowHistoryTitle(done)).toBe('مراجعة التسليم');
  });
  it('shows urgent notices first even when they were previously snoozed', () => {
    const urgent = notice('urgent', { urgent: true });
    const normal = notice('normal');
    const inbox = groupNotifications([normal, urgent], 'a', { urgent: 120, normal: 120 }, 100);
    expect(inbox.groups).toEqual([{ id: 'urgent', items: [urgent] }]);
    expect(inbox.snoozed).toEqual([normal]);
    expect(inbox.unreadCount).toBe(1);
  });

  it('sorts categories and restores expired items without changing their read status', () => {
    const unreadOld = notice('old');
    const unreadNew = notice('new', { createdAt: '2026-11-20T12:00:00Z' });
    const readNew = notice('read', { createdAt: '2026-11-20T13:00:00Z', isRead: true });
    const other = notice('broadcast', { userId: 'all', category: undefined });
    const inbox = groupNotifications([readNew, other, unreadOld, notice('private', { userId: 'b' }), unreadNew], 'a', { old: 100 }, 100);
    expect(inbox.groups).toEqual([
      { id: 'news', items: [unreadNew, unreadOld, readNew] }, { id: 'other', items: [other] },
    ]);
    expect(inbox.snoozed).toEqual([]);
    expect(inbox.unreadCount).toBe(3);
  });

  it('reads only the authenticated account key and ignores malformed or expired records', () => {
    const values = new Map([[notificationSnoozeKey('a'), JSON.stringify({ live: 101, expired: 99, corrupt: '105', future: SNOOZE_MS + 101 })]]);
    const storage = { getItem: (key: string) => values.get(key) ?? null };
    expect(readNotificationSnoozes(storage, 'a', 100)).toEqual({ live: 101 });
    expect(readNotificationSnoozes(storage, 'b', 100)).toEqual({});
    expect(readNotificationSnoozes({ getItem: () => '{' }, 'a', 100)).toEqual({});
  });

  it('keeps the given internal path intact when its screen is allowed', () => {
    const canOpen = (view: string) => view === 'roster';
    expect(notificationInboxPath('/roster/handover/shift-1?origin=inbox', canOpen)).toBe('/roster/handover/shift-1?origin=inbox');
    expect(notificationInboxPath('/news/story-1', canOpen)).toBeNull();
    for (const path of ['//external.example/roster', '/roster/%ZZ', '/roster/../news', '/toString']) {
      expect(notificationInboxPath(path, () => true)).toBeNull();
    }
  });

  it('groups exact accessible targets without merging a section or inaccessible item', () => {
    const notices = [
      notice('a', { linkUrl: '/tasks/task-1' }), notice('b', { linkUrl: '/tasks' }),
      notice('c', { linkUrl: '/tasks/task-1', isRead: true }), notice('d', { linkUrl: '/tasks' }),
      notice('e', { linkUrl: '/news/story-1' }), notice('f', { linkUrl: '/news/story-1' }),
    ];
    const groups = groupNoticeTargets(notices, entry => notificationInboxPath(entry.linkUrl, view => view === 'tasks'));
    expect(groups.map(group => group.map(entry => entry.id))).toEqual([['a', 'c'], ['b'], ['d'], ['e'], ['f']]);
  });
});
