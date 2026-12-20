import { afterEach, expect, it, vi } from 'vitest';
import { graphicsStudioNavigation, GRAPHICS_STUDIO_NAV } from '../../src/components/media/graphicsStudioNavigation';
import { RbacService } from '../../src/services/rbacService';
import type { User } from '../../src/types';

vi.mock('../../src/services/rbacService', () => ({
  RbacService: { canOpenScreen: vi.fn(), hasPermission: vi.fn() },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('uses the same media permission and release gate for the rail, switcher and deep link', () => {
  const user = { id: 'reviewer' } as User;
  const granted = new Set(['media.view', 'media.graphics_approve']);
  vi.mocked(RbacService.hasPermission).mockImplementation((_user, permission) => granted.has(permission));
  vi.mocked(RbacService.canOpenScreen).mockImplementation((_user, section) => section === 'media');
  vi.stubEnv('VITE_MADAR_GRAPHICS_STUDIO_DRAFTS', 'true');
  expect(GRAPHICS_STUDIO_NAV).toBe('media/graphics-studio');
  expect(graphicsStudioNavigation(user)?.label).toBe('استوديو الجرافيك');
  expect(graphicsStudioNavigation()).toBeNull();
  granted.add('work.assigned_only');
  expect(graphicsStudioNavigation(user)).toBeNull();
  granted.delete('work.assigned_only');
  granted.delete('media.view');
  expect(graphicsStudioNavigation(user)).toBeNull();
  granted.add('media.view');
  vi.mocked(RbacService.canOpenScreen).mockReturnValueOnce(false);
  expect(graphicsStudioNavigation(user)).toBeNull();
  vi.stubEnv('VITE_MADAR_GRAPHICS_STUDIO_DRAFTS', 'false');
  expect(graphicsStudioNavigation(user)).toBeNull();
});
