import { afterEach, expect, it, vi } from 'vitest';
import { canCreateInfographics, canOpenGraphicsControl, graphicsStudioNavigation, GRAPHICS_STUDIO_NAV } from '../../src/components/media/graphicsStudioNavigation';
import { RbacService } from '../../src/services/rbacService';
import type { User } from '../../src/types';

vi.mock('../../src/services/rbacService', () => ({
  RbacService: { canOpenScreen: vi.fn(), hasPermission: vi.fn() },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('keeps control and video separate and requires bulletin access in the current station', () => {
  const user = { id: 'op', stationId: 'gaza', departmentId: 'graphics' } as User;
  const grants = new Set(['media.view', 'rundown.view']);
  vi.mocked(RbacService.hasPermission).mockImplementation((_user, key) => grants.has(key));
  vi.mocked(RbacService.canOpenScreen).mockImplementation((_user, key) => key === 'media' || key === 'bulletins');
  vi.stubEnv('VITE_MADAR_GRAPHICS_STUDIO_DRAFTS', 'true');
  expect(canOpenGraphicsControl(user)).toBe(true);
  expect(canCreateInfographics(user)).toBe(false);
  expect(canOpenGraphicsControl({ ...user, stationId: '' })).toBe(false);
  expect(canOpenGraphicsControl({ ...user, departmentId: '' })).toBe(false);
  grants.delete('rundown.view');
  grants.add('media.upload');
  expect(canOpenGraphicsControl(user)).toBe(false);
  expect(canCreateInfographics(user)).toBe(true);
  grants.add('rundown.view');
  vi.mocked(RbacService.canOpenScreen).mockImplementation((_user, key) => key === 'media');
  expect(canOpenGraphicsControl(user)).toBe(false);
  grants.add('work.assigned_only');
  expect(canCreateInfographics(user)).toBe(false);
});

it('uses the same media permission and release gate for the rail, switcher and deep link', () => {
  const user = { id: 'reviewer' } as User;
  const granted = new Set(['media.view', 'media.graphics_approve']);
  vi.mocked(RbacService.hasPermission).mockImplementation((_user, permission) => granted.has(permission));
  vi.mocked(RbacService.canOpenScreen).mockImplementation((_user, section) => section === 'media');
  vi.stubEnv('VITE_MADAR_GRAPHICS_STUDIO_DRAFTS', 'true');
  expect(GRAPHICS_STUDIO_NAV).toBe('media/graphics-studio');
  expect(graphicsStudioNavigation(user)?.label).toBe('استوديو الجرافيك');
  granted.add('media.upload');
  expect(graphicsStudioNavigation(user)?.canDesign).toBe(false);
  granted.delete('media.upload');
  granted.add('media.graphics_design');
  vi.stubGlobal('window', { location: { origin: 'https://news.example' } });
  vi.stubEnv('VITE_MADAR_GRAPHICS_STUDIO_URL', 'https://studio.example');
  expect(graphicsStudioNavigation(user)).toMatchObject({ canDesign: true, pilotUrl: 'https://studio.example/' });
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
