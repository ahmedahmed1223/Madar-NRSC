import { canOpenGraphicsControl } from '../components/media/graphicsStudioNavigation';
import { assignedWorkOnly } from '../shared/assignedWork';
import type { User } from '../types';
import { RbacService } from './rbacService';

export { playoutDownload, previousStudioRelease, previousStudioVersion, studioArchives, studioInstaller, studioVersion } from '../shared/studioRelease';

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
