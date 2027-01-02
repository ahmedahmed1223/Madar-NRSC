import { describe, expect, it } from 'vitest';
import { NAV_SECTIONS, defaultFolded, isSimpleNavItem, visibleSavedShortcuts, mergeSectionOrder, sectionOfScreen, sectionOrderFor } from '../../src/shared/navigation';
import { ASSIGNABLE_SCREENS } from '../../src/shared/screens';
import { QUICK_SCREENS } from '../../src/shared/commandPalette';

describe('navigation rail', () => {
  it('deduplicates the old report shortcut while respecting the direct screen grant', () => {
    const stored = ['tasks','reports/work-log','hr','work-log-reports'];
    expect(visibleSavedShortcuts(stored, () => true)).toEqual(['tasks','work-log-reports','hr']);
    expect(visibleSavedShortcuts(stored, id => id !== 'work-log-reports')).toEqual(['tasks','hr']);
    expect(visibleSavedShortcuts([], () => true)).toEqual([]);
  });
  it('offers standard shortcuts for authorized HR and work-log supervisors without exposing denied pages', () => {
    expect(isSimpleNavItem('hr', true)).toBe(true);
    expect(isSimpleNavItem('work-log-reports', true)).toBe(true);
    expect(isSimpleNavItem('work-log-reports', false, true)).toBe(false);
    expect(isSimpleNavItem('hr', false, true)).toBe(false);
    expect(visibleSavedShortcuts(['tasks','hr','work-log-reports'],id => id !== 'hr')).toEqual(['tasks','work-log-reports']);
    expect(visibleSavedShortcuts(['tasks'],() => true)).toEqual(['tasks']);
    expect(visibleSavedShortcuts(null,() => true)).toBeNull();
  });
  it('puts «عملي» first for everyone and administration last for staff', () => {
    expect(sectionOrderFor({ role: 'REPORTER' })).toEqual(['work', 'newsroom', 'programs', 'resources', 'graphics', 'air', 'admin', 'archive', 'system', 'help']);
    expect(sectionOrderFor({ role: 'DIRECTOR' })).toEqual(['work', 'air', 'programs', 'newsroom', 'resources', 'graphics', 'admin', 'archive', 'system', 'help']);
    expect(sectionOrderFor({ role: 'MONTAGE' })).toEqual(['work', 'resources', 'graphics', 'newsroom', 'programs', 'air', 'admin', 'archive', 'system', 'help']);
    expect(sectionOrderFor({ role: 'PREPARER' })[1]).toBe('programs');
  });

  it('brings administration up for managers', () => {
    for (const role of ['SUPER_ADMIN', 'ADMIN', 'MAIN_STATION_MANAGER', 'STATION_MANAGER']) expect(sectionOrderFor({ role }).slice(0, 2)).toEqual(['work', 'admin']);
  });

  it('uses the department for roles it does not know', () => {
    expect(sectionOrderFor({ role: 'CUSTOM_X', departmentId: 'montage' })[1]).toBe('resources');
    expect(sectionOrderFor({ role: 'CUSTOM_X', departmentId: 'control' })[1]).toBe('air');
    expect(sectionOrderFor(null)[1]).toBe('newsroom');
  });

  it('folds everything after the two main domains at first', () => {
    expect(defaultFolded(sectionOrderFor({ role: 'REPORTER' }))).toEqual(['resources', 'graphics', 'air', 'admin', 'archive', 'system', 'help']);
    expect(defaultFolded(sectionOrderFor({ role: 'ADMIN' }))).toEqual(['programs', 'resources', 'graphics', 'air', 'archive', 'system', 'help']);
  });

  it('groups Madar graphics without moving the existing newsroom or changing a saved order', () => {
    for (const focus of ['graphics-studio', 'graphics-control', 'auto-graphics']) {
      expect(sectionOfScreen('media/' + focus)).toBe('graphics');
    }
    expect(sectionOfScreen('breaking')).toBe('newsroom');
    expect(sectionOfScreen('media')).toBe('resources');
    const order = sectionOrderFor({ role: 'DIRECTOR' });
    expect(mergeSectionOrder(order, ['work', 'resources', 'air']).slice(0, 4)).toEqual(['work', 'resources', 'graphics', 'air']);
    expect(mergeSectionOrder(order, ['work', 'graphics', 'air', 'resources']).slice(0, 4)).toEqual(['work', 'graphics', 'air', 'resources']);
  });

  it('places every screen in exactly one section, and knows where inner pages belong', () => {
    const placed = Object.values(NAV_SECTIONS).flatMap((s) => s.items);
    expect(new Set(placed).size).toBe(placed.length);
    for (const nav of ASSIGNABLE_SCREENS) expect(placed, nav).toContain(nav);
    for (const nav of placed) expect(QUICK_SCREENS.some((s) => s.nav === nav), nav).toBe(true);
    expect(sectionOfScreen('news-editor')).toBe('newsroom');
    expect(sectionOfScreen('episode-workspace')).toBe('programs');
    expect(sectionOfScreen('database')).toBe('system');
    expect(sectionOfScreen('settings')).toBe('system');
    expect(sectionOfScreen('users')).toBe('system');
    expect(sectionOfScreen('audit')).toBe('system');
    expect(sectionOfScreen('tests')).toBe('system');
    expect(NAV_SECTIONS.admin.items).toEqual(['work-log-reports', 'workload', 'roster', 'hr', 'reports']);
    expect(sectionOfScreen('trash')).toBe('archive');
    expect(sectionOrderFor({ role: 'ADMIN' }).slice(-3)).toEqual(['archive', 'system', 'help']);
    expect(sectionOfScreen('dashboard')).toBeUndefined();
  });
});
