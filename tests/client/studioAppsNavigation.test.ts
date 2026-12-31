import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { apiService } from '../../src/services/api';
import { canOpenDestination } from '../../src/services/navigationAccess';
import * as navigationAccess from '../../src/services/navigationAccess';
import { RbacService } from '../../src/services/rbacService';
import { isKnownScreen, parsePath, routeToPath, screenTitle } from '../../src/services/router';
import { matchScreens, sanitizeScreenShortcuts } from '../../src/shared/commandPalette';
import { sectionOfScreen } from '../../src/shared/navigation';
import { notificationInboxPath } from '../../src/shared/notificationInbox';
import { ASSIGNABLE_SCREENS } from '../../src/shared/screens';
import type { User } from '../../src/types';

const root = { id: 'root', role: 'SUPER_ADMIN', isActive: true } as User;
const presenter = { id: 'reader', role: 'PRESENTER', isActive: true } as User;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('links studio apps directly without restoring an on-air show or adding a role screen', () => {
  expect(isKnownScreen('studio-apps')).toBe(true);
  expect(parsePath('/studio-apps').view).toBe('studio-apps');
  expect(routeToPath({ nav: 'studio-apps', airShowId: 'show-1' })).toBe('/studio-apps');
  expect(screenTitle('studio-apps')).toContain('تطبيقات الاستوديو');
  expect(sectionOfScreen('studio-apps')).toBe('air');
  expect(ASSIGNABLE_SCREENS).not.toContain('studio-apps');
  expect(matchScreens('playout', () => true).map(s => s.nav)).toContain('studio-apps');
  expect(sanitizeScreenShortcuts(['studio-apps'])).toEqual(['studio-apps']);
});

it('inherits access from the available tools without requiring an on-air role screen', () => {
  const roles = RbacService.getRoleDefinitions().map(role =>
    role.roleCode === 'PRESENTER' ? { ...role, screens: ['bulletins'] } : role);
  vi.spyOn(RbacService, 'getRoleDefinitions').mockReturnValue(roles);
  expect(canOpenDestination(root, 'studio-apps')).toBe(true);
  expect(canOpenDestination(presenter, 'studio-apps')).toBe(true);
  expect(canOpenDestination(presenter, 'prompter-control')).toBe(true);
  expect(canOpenDestination(presenter, 'on-air')).toBe(false);
  expect(notificationInboxPath('/studio-apps', nav => canOpenDestination(presenter, nav))).toBe('/studio-apps');
  expect(notificationInboxPath('/studio-apps', nav => canOpenDestination({ ...presenter, isActive: false }, nav))).toBeNull();
  expect(canOpenDestination({ ...presenter, role: 'JOURNALIST' }, 'studio-apps')).toBe(false);
  expect(canOpenDestination(undefined, 'studio-apps')).toBe(false);
});

function menu(user: User, device: 'desktop' | 'mobile', mode: 'professional' | 'simple', shortcuts?: string[]) {
  const mobile = device === 'mobile';
  const modeKey = 'madar:' + device + '-navigation:' + user.id;
  vi.stubGlobal('window', { matchMedia: () => ({ matches: mobile }), location: { origin: 'https://news.example' } });
  vi.stubGlobal('localStorage', { getItem: (key: string) => {
    if (key === modeKey) return mode;
    if (key === modeKey + ':shortcuts-v1' && shortcuts) return JSON.stringify(shortcuts);
    if (key === 'madar-nav-folded:' + user.id) return '[]';
    return null;
  } });
  return renderToStaticMarkup(createElement(Sidebar, { currentUser: user, activeNav: 'dashboard', isMobileOpen: mobile }));
}

it.each(['desktop', 'mobile'] as const)('shows studio apps in the %s air section and the default simple menu', device => {
  vi.stubGlobal('__APP_VERSION__', 'test');
  vi.spyOn(apiService, 'getChatReads').mockReturnValue(undefined);
  expect(menu(root, device, 'professional')).toContain('تطبيقات الاستوديو');
  const simple = menu(presenter, device, 'simple');
  expect(simple).toContain('data-mode="simple"');
  expect(simple).toContain('تطبيقات الاستوديو');
  expect(menu(presenter, device, 'simple', ['help'])).not.toContain('تطبيقات الاستوديو');
  expect(menu(presenter, device, 'simple', ['studio-apps'])).toContain('تطبيقات الاستوديو');
  expect(menu({ ...presenter, isActive: false }, device, 'simple', ['studio-apps'])).not.toContain('تطبيقات الاستوديو');
});


it('evaluates route visibility once per render and rechecks it for the next authority state', () => {
  vi.stubGlobal('__APP_VERSION__', 'test');
  vi.spyOn(apiService, 'getChatReads').mockReturnValue(undefined);
  const original = navigationAccess.canOpenDestination;
  let hrAllowed = true;
  const check = vi.spyOn(navigationAccess, 'canOpenDestination').mockImplementation((user, nav) =>
    nav === 'hr' ? hrAllowed : original(user, nav));
  expect(menu(root, 'desktop', 'professional')).toContain('الموارد البشرية');
  expect(check.mock.calls.filter(([,nav]) => nav === 'hr')).toHaveLength(1);
  expect(check.mock.calls.filter(([,nav]) => nav === 'work-projects')).toHaveLength(1);
  check.mockClear();
  hrAllowed = false;
  expect(menu(root, 'desktop', 'professional')).not.toContain('الموارد البشرية');
  expect(check.mock.calls.filter(([,nav]) => nav === 'hr')).toHaveLength(1);
  check.mockClear();
  expect(menu(root, 'mobile', 'simple', ['hr','work-projects'])).not.toContain('الموارد البشرية');
  expect(check.mock.calls.filter(([,nav]) => nav === 'hr')).toHaveLength(1);
});
