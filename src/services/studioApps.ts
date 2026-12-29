import { canOpenGraphicsControl } from '../components/media/graphicsStudioNavigation';
import { assignedWorkOnly } from '../shared/assignedWork';
import type { User } from '../types';
import { RbacService } from './rbacService';

// Keep the desktop release fixed across web patches until the packages are rebuilt.
export const studioVersion = '10.5.0';
const release = 'https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v' + studioVersion + '/';
export const studioInstaller = release + 'MadarStudioSetup-Windows-x64.exe';
export const playoutDownload = release + 'MadarPlayout-Windows-x64.zip';

// This page is a shortcut to the tools the operator already has. The server
// checks station, department, source and media rights again at import time.
export function studioAccess(user: User) {
  const can = (key: string) => RbacService.hasPermission(user, key);
  const playout = !!user.stationId && !!user.departmentId && !assignedWorkOnly(can) &&
    can('rundown.view') && can('media.view') && RbacService.canOpenScreen(user, 'media') &&
    (RbacService.canOpenScreen(user, 'bulletins') || RbacService.canOpenScreen(user, 'episodes'));
  return { playout, graphics: canOpenGraphicsControl(user), prompter: RbacService.canOpenPrompter(user) };
}

export function canOpenStudioApps(user?: User | null) {
  return !!user && Object.values(studioAccess(user)).some(Boolean);
}
