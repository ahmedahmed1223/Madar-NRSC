import { RbacService } from '../../services/rbacService';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import type { User } from '../../types';

export { AUTO_GRAPHICS_NAV, GRAPHICS_CONTROL_NAV, GRAPHICS_STUDIO_NAV } from '../../shared/navigation';

export function canOpenGraphicsControl(user?: User) {
  return !!user?.stationId && !!user.departmentId && !!graphicsStudioNavigation(user) &&
    RbacService.canOpenScreen(user, 'bulletins') && RbacService.hasPermission(user, 'rundown.view');
}

export function canCreateInfographics(user?: User) {
  return !!user && RbacService.canOpenScreen(user, 'media') && RbacService.hasPermission(user, 'media.view') &&
    RbacService.hasPermission(user, 'media.upload') && !assignedWorkOnly(permission => RbacService.hasPermission(user, permission));
}

export function graphicsStudioNavigation(user?: User) {
  if (!user || import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS === 'false' ||
      !RbacService.canOpenScreen(user, 'media') || !RbacService.hasPermission(user, 'media.view') ||
      assignedWorkOnly(permission => RbacService.hasPermission(user, permission))) return null;
  const canDesign = RbacService.hasPermission(user, 'media.graphics_design');
  const pilotUrl = import.meta.env.DEV && canDesign
    ? approvedOgrafStudioUrl(import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_URL, window.location.origin)
    : undefined;
  return { pilotUrl, canDesign, label: pilotUrl ? 'استوديو الجرافيك التجريبي' : 'استوديو الجرافيك' };
}
