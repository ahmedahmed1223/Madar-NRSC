import { describe, expect, it } from 'vitest';
import { mergeSectionOrder } from '../../src/shared/navigation';
import { launcherScope, matchesLauncherScope } from '../../src/shared/launcherScope';
import { collectMissedReminders } from '../../src/services/missedPersonalReminders';
import { groupWorkspaceTabs, savedWorkspaceTabs } from '../../src/services/workspaceLayoutPreferences';
import { workspaceRecordKey } from '../../src/services/workspaceRecords';

describe('employee workspace', () => {
  it('orders only current sections, ignoring obsolete entries and duplicate preferences', () => {
    expect(mergeSectionOrder(['work', 'newsroom', 'programs'], ['programs', 'admin', 'newsroom', 'programs']))
      .toEqual(['programs', 'newsroom', 'work']);
  });

  it('filters duplicate headlines by station, responsibility and inclusive period, excluding unknown archive metadata', () => {
    const record = { title: 'بلاغ', editorName: 'سمير', date: '2026-12-10', stationId: 'north' };
    const filter = { owner: 'سمير', station: 'north', from: '2026-12-10', to: '2026-12-11' };
    const results = [record, { ...record, stationId: 'south' }, { ...record, editorName: 'أحمد' },
      { ...record, date: '2026-12-09' }, { title: record.title }];
    expect(results.filter(result => matchesLauncherScope(launcherScope(result), filter))).toEqual([record]);
  });

  it('groups eight tabs and retains exactly two drafts and a pinned bulletin', () => {
    const tabs = (['episode', 'news', 'program', 'card', 'bulletin', 'news', 'story', 'task'] as const)
      .map((kind, index) => ({ kind, id: String(index), draft: kind === 'news' }));
    expect(groupWorkspaceTabs(tabs).slice(0, 4)).toEqual(['news:1', 'bulletin:4', 'news:5', 'story:6']);
    const saved = savedWorkspaceTabs(tabs, ['bulletin:4'], 'program:2');
    expect(saved.at(-1)?.kind).toBe('program');
    expect(tabs.filter(tab => !saved.includes(tab)).map(workspaceRecordKey)).toEqual(['news:1', 'bulletin:4', 'news:5']);
  });

  it('summarizes three missed reminders once per account and reminder instant', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
    const tasks = [1, 2, 3, 4, 5].map(id => ({ id: String(id), title: 'خاص', notes: '', ownerId: id === 5 ? 'b' : 'a',
      createdAt: '', updatedAt: '', completed: id === 4, dueAt: null, reminderSentFor: null, reminderAt: new Date(id * 1000).toISOString() }));
    expect(collectMissedReminders(tasks, 'a', 6000, storage)).toHaveLength(3);
    expect(collectMissedReminders(tasks, 'a', 7000, storage)).toHaveLength(0);
    expect(collectMissedReminders(tasks, 'b', 7000, storage)).toHaveLength(1);
    expect([...map.values()].join('')).not.toContain('خاص');
  });
});
