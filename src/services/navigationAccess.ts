import type { User } from '../types';
import { RbacService } from './rbacService';
import { canOpenStudioApps } from './studioApps';

/** The studio launcher inherits access from its tools, even for roles with an explicit list of screens. */
export function canOpenDestination(user: User | null | undefined, nav: string): boolean {
  return nav === 'studio-apps' ? canOpenStudioApps(user) : RbacService.canOpenScreen(user, nav);
}
