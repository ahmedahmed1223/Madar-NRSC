import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../src/services/api';
import { dataStore } from '../../src/services/dataStore';
import { RbacService } from '../../src/services/rbacService';
import { currentRecentTitle } from '../../src/services/recentRecordAccess';
import type { EditorialTask, NewsItem, User } from '../../src/types';

const user = { id: 'u-1' } as User;

afterEach(() => { vi.restoreAllMocks(); });

describe('recent-record access', () => {
  it('never resolves cache values from a different or unhydrated scope, or through a denied screen', () => {
    const entry = { kind: 'news' as const, id: 'n-1' };
    const db = vi.spyOn(dataStore, 'workspaceDatabase').mockReturnValue('db-1');
    const canOpen = vi.spyOn(RbacService, 'canOpenScreen').mockImplementation((_user, nav) => nav !== 'news-editor');
    const lookup = vi.spyOn(ApiService, 'getNewsById').mockReturnValue({ id: 'n-1', title: 'مادة خاصة' } as NewsItem);
    expect(currentRecentTitle(entry, user, 'db-2')).toBeNull();
    expect(canOpen).not.toHaveBeenCalled();
    expect(currentRecentTitle(entry, user, 'db-1')).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    canOpen.mockReturnValue(true);
    expect(currentRecentTitle(entry, user, 'db-1')).toBe('مادة خاصة');
    lookup.mockReturnValue({ id: 'n-1', title: 'العنوان الجديد' } as NewsItem);
    expect(currentRecentTitle(entry, user, 'db-1')).toBe('العنوان الجديد');
    lookup.mockReturnValue(undefined);
    expect(currentRecentTitle(entry, user, 'db-1')).toBeNull();
    db.mockReturnValue(null);
    expect(currentRecentTitle(entry, user, 'db-1')).toBeNull();
  });

  it('does not offer unavailable tasks to assigned-work-only accounts', () => {
    vi.spyOn(dataStore, 'workspaceDatabase').mockReturnValue('db-1');
    vi.spyOn(RbacService, 'canOpenScreen').mockReturnValue(true);
    vi.spyOn(RbacService, 'hasPermission').mockImplementation((_user, permission) => permission === 'work.assigned_only');
    vi.spyOn(ApiService, 'getTasks').mockReturnValue([
      { id: 'task-mine', title: 'عملي', assigneeId: 'u-1' },
      { id: 'task-other', title: 'عمل زميل', assigneeId: 'u-2' },
    ] as EditorialTask[]);
    expect(currentRecentTitle({ kind: 'task', id: 'task-mine' }, user, 'db-1')).toBe('عملي');
    expect(currentRecentTitle({ kind: 'task', id: 'task-other' }, user, 'db-1')).toBeNull();
  });
});
