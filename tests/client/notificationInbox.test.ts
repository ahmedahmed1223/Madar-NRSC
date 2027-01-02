import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, User } from '../../src/types';
import { NotificationInbox, openNoticeSource } from '../../src/components/layout/NotificationInbox';
import { apiService } from '../../src/services/api';
import { groupNoticeTargets, groupNotifications, notificationInboxPath, notificationSnoozeKey, readNotificationSnoozes, SNOOZE_MS, workflowHistoryTitle } from '../../src/shared/notificationInbox';
import { requiresNotificationAcknowledgment } from '../../src/shared/notifications';

const notice = (id: string, changes: Partial<AppNotification> = {}): AppNotification => ({
  id, userId: 'a', title: id, message: '', type: 'SYSTEM', category: 'news',
  isRead: false, createdAt: '2026-11-20T10:00:00Z', ...changes,
});

describe('notification inbox', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps the original priority of a completed action without implying a read or an acknowledgement', () => {
    vi.spyOn(apiService, 'getRoster').mockReturnValue([]);
    const done = notice('review', { category: 'assignment', urgent: true, actionKind: 'card-review', resolvedAt: '2026-11-20T10:05:00Z' });
    const html = renderToStaticMarkup(createElement(NotificationInbox, {
      userId: 'a', inbox: groupNotifications([done], 'a', {}, 0),
      onMarkRead: vi.fn(), onNavigate: vi.fn(), pathFor: () => null,
    }));
    expect(html).toContain('عاجل');
    expect(html).toContain('انتهى الإجراء');
    expect(html).toContain('لم تسجّل إقرارًا');
    expect(html).toContain('غير مقروء');
    expect(html).not.toContain('يتطلب إقرار القراءة');
  });

  it('provides creation time and details for snoozed notifications without exposing forbidden links', () => {
    vi.spyOn(apiService, 'getRoster').mockReturnValue([]);
    const row = notice('later', { linkUrl: '/users/private' });
    const html = renderToStaticMarkup(createElement(NotificationInbox, {
      userId: 'a', inbox: groupNotifications([row], 'a', { later: 100 }, 0), showSnoozed: true,
      onMarkRead: vi.fn(), onDetails: vi.fn(), onSnooze: vi.fn(), onNavigate: vi.fn(), pathFor: () => null,
    }));
    expect(html).toContain(row.createdAt);
    expect(html).toContain('التفاصيل');
    expect(html).toContain('إلغاء التأجيل');
    expect(html).not.toContain(row.linkUrl);
  });

  it('cannot mark the entire inbox read while the detail pane replaces the list', () => {
    vi.spyOn(apiService, 'getRoster').mockReturnValue([]);
    const props = {
      userId: 'a', inbox: groupNotifications([notice('ordinary')], 'a', {}, 0),
      onMarkAllRead: vi.fn(), onMarkRead: vi.fn(), onNavigate: vi.fn(), pathFor: () => null,
    };
    const label = 'تحديد التنبيهات العادية كمقروءة';
    expect(renderToStaticMarkup(createElement(NotificationInbox, props))).toContain(label);
    expect(renderToStaticMarkup(createElement(NotificationInbox, { ...props, detail: 'تفاصيل الإشعار' }))).not.toContain(label);
  });

  it('opens the current source and marks only the recipient’s ordinary, unresolved notice read', () => {
    vi.spyOn(apiService, 'getCurrentUser').mockReturnValue({ id: 'a' } as User);
    const path = '/news/story';
    const rows = [
      notice('ordinary'), notice('urgent', { urgent: true, category: 'assignment' }),
      notice('resolved', { resolvedAt: '2026-11-20T10:05:00Z' }), notice('read', { isRead: true }),
      notice('broadcast', { userId: 'all' }),
    ].map(row => ({ ...row, linkUrl: path }));
    vi.spyOn(apiService, 'getNotifications').mockReturnValue(rows);
    const read: string[] = [];
    const destinations: string[] = [];
    const actions = {
      userId: 'a', pathFor: (row: AppNotification) => notificationInboxPath(row.linkUrl, () => true),
      onMarkRead: (id: string) => read.push(id), onNavigate: (url: string) => destinations.push(url),
    };
    for (const row of rows) openNoticeSource({ ...row, urgent: false }, path, actions);
    expect(read).toEqual(['ordinary']);
    expect(destinations).toEqual([path, path, path, path, path]);
  });

  it('rejects deleted, redirected and inaccessible sources or a changed account before marking read', () => {
    const account = vi.spyOn(apiService, 'getCurrentUser').mockReturnValue({ id: 'a' } as User);
    const row = notice('ordinary', { linkUrl: '/news/story' });
    const records = vi.spyOn(apiService, 'getNotifications').mockReturnValue([]);
    const actions = {
      userId: 'a', pathFor: (item: AppNotification) => item.linkUrl ?? null, onMarkRead: vi.fn(), onNavigate: vi.fn(),
    };
    openNoticeSource(row, '/news/story', actions);
    records.mockReturnValue([{ ...row, linkUrl: '/news/other' }]);
    openNoticeSource(row, '/news/story', actions);
    records.mockReturnValue([row]);
    openNoticeSource(row, '/news/story', { ...actions, pathFor: () => null });
    const shared = { ...row, userId: 'all' };
    records.mockReturnValue([shared]);
    account.mockReturnValue({ id: 'b' } as User);
    openNoticeSource(shared, '/news/story', actions);
    expect(actions.onMarkRead).not.toHaveBeenCalled();
    expect(actions.onNavigate).not.toHaveBeenCalled();
  });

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
