import { describe, expect, it } from 'vitest';
import { DASHBOARD_TAB_KEYS, DASHBOARD_PANEL_KEYS, sanitizeDashboardPreferences, visibleDashboardTabs, dashboardTabChoice, reorderDashboardKeys } from '../../src/shared/dashboardPreferences';

describe('personal dashboard preferences', () => {
  it('defaults to the incumbent tab and card order and rejects unknown or duplicate ids', () => {
    const value = sanitizeDashboardPreferences({ order: ['air', 'air', 'forged'], hidden: ['management', 'forged'], panelOrder: ['work-trend', 'work-trend', 1], hiddenPanels: ['work-overview', 'forged'] });
    expect(value.order).toEqual(['air', 'work', 'management']);
    expect(value.hidden).toEqual(['management']);
    expect(value.panelOrder[0]).toBe('work-trend');
    expect(value.panelOrder).toHaveLength(DASHBOARD_PANEL_KEYS.length);
    expect(value.hiddenPanels).toEqual(['work-overview']);
    expect(sanitizeDashboardPreferences(null).order).toEqual([...DASHBOARD_TAB_KEYS]);
  });
  it('filters before ordering, refuses to show unauthorized or no tabs and picks a visible fallback', () => {
    const value = sanitizeDashboardPreferences({ order: ['management', 'air', 'work'], hidden: ['work', 'air'] });
    expect(visibleDashboardTabs(value, ['work','air','management'])).toEqual(['management']);
    expect(visibleDashboardTabs(value, ['work'])).toEqual(['work']);
    expect(visibleDashboardTabs(sanitizeDashboardPreferences({ order: ['management','air','work'], hidden: ['work','air','management'] }), ['work','air'])).toEqual(['work']);
    expect(dashboardTabChoice('management', ['work','air'])).toBe('work');
    expect(dashboardTabChoice('air', ['work','air'])).toBe('air');
  });
  it('reorders only the visible authorized group, retaining other stored choices', () => {
    expect(reorderDashboardKeys(['work','air','management'], ['work','management'], 'management', -1)).toEqual(['management','air','work']);
    expect(reorderDashboardKeys(['work','air','management'], ['work','management'], 'work', -1)).toEqual(['work','air','management']);
  });
});
