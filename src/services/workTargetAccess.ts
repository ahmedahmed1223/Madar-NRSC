import type { User } from '../types';
import type { ProductionCard } from '../shared/productionCards';
import { assignedWorkOnly } from '../shared/assignedWork';
import { moduleForScreen } from '../shared/moduleAccess';
import { apiService } from './api';
import { dataStore } from './dataStore';
import { RbacService } from './rbacService';
import { isKnownScreen, parsePath } from './router';

export function cardTargetPath(card: Pick<ProductionCard, 'target'> | null | undefined): string | null {
  const target = card?.target;
  if (!target?.id) return null;
  if (target.kind === 'news') return `/news/${encodeURIComponent(target.id)}`;
  if (target.kind === 'episode') return `/episodes/${encodeURIComponent(target.id)}`;
  if (target.kind === 'bulletin') return `/bulletins/${encodeURIComponent(target.id)}`;
  return null;
}

/**
 * Checks whether `user` can safely open an in-app target path (`RbacService.canOpenScreen`,
 * `dataStore.moduleAvailability`, read permissions, and `work.assigned_only` scope).
 */
export function canOpenWorkTarget(user: User | undefined | null, path: string | null | undefined): boolean {
  if (!user || !user.isActive || !path) return false;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const { view, id } = parsePath(normalized);
  if (!view || !isKnownScreen(view)) return false;

  const module = moduleForScreen(view);
  if (module && (dataStore.moduleAvailability(user.id, module) === false || !RbacService.canUseModule(user, module))) {
    return false;
  }
  if (!RbacService.canOpenScreen(user, view)) return false;

  const can = (permission: string) => RbacService.hasPermission(user, permission);
  if (view === 'cards' && id && !apiService.getCard(id)) return false;
  if (assignedWorkOnly(can)) {
    if (view === 'tasks') return true;
    if (view === 'cards') return true;
    return false;
  }

  if (view === 'news' && !can('news.view')) return false;
  if (view === 'programs' && !(can('programs.view') || can('programs.manage'))) return false;
  if (view === 'episodes' && !(['rundown.view', 'rundown.edit', 'episodes.create', 'episodes.edit'].some(can) || (!!id && apiService.getEpisodes().some(ep => ep.id === id)))) {
    return false;
  }
  if (view === 'bulletins' && !(['rundown.view', 'bulletins.edit', 'bulletins.manage', 'bulletins.approve'].some(can) || (!!id && apiService.getBulletins().some(b => b.id === id)))) {
    return false;
  }
  return true;
}
