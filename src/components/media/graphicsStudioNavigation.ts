import { RbacService } from '../../services/rbacService';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import type { User } from '../../types';

// A focused media route, never an independently assignable screen.
export const GRAPHICS_STUDIO_NAV = 'media/graphics-studio';
export const AUTO_GRAPHICS_NAV = 'media/auto-graphics';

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
