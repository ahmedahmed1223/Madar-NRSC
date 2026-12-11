import type { RecentEntry, RecentKind } from '../shared/commandPalette';
import { assignedWorkOnly, cardAssignedTo, taskAssignedTo } from '../shared/assignedWork';
import type { EditorialTask, User } from '../types';
import { ApiService } from './api';
import { dataStore } from './dataStore';
import { RbacService } from './rbacService';

const RECORD_SCREENS: Record<RecentKind, readonly string[]> = {
  news: ['news', 'news-editor'], program: ['programs', 'program-detail'], episode: ['episodes', 'episode-workspace'],
  guest: ['guests'], task: ['tasks'], bulletin: ['bulletins'], card: ['cards'], story: ['stories'],
};

/** Resolves display data only from the current account's authorized cache, never from storage. */
export function currentRecentTitle(entry: RecentEntry, user: User | undefined, databaseId: string | null): string | null {
  if (!user || !databaseId || dataStore.workspaceDatabase(user.id) !== databaseId) return null;
  if (!RECORD_SCREENS[entry.kind].every(screen => RbacService.canOpenScreen(user, screen))) return null;
  const assignedOnly = () => assignedWorkOnly(permission => RbacService.hasPermission(user, permission));
  switch (entry.kind) {
    case 'news': return ApiService.getNewsById(entry.id)?.title ?? null;
    case 'story': return ApiService.getStories().find(story => story.id === entry.id)?.title ?? null;
    case 'program': return ApiService.getProgramById(entry.id)?.name ?? null;
    case 'episode': return ApiService.getEpisodeById(entry.id)?.title ?? null;
    case 'guest': return ApiService.getGuests().find(guest => guest.id === entry.id)?.fullName ?? null;
    case 'task': {
      const task = ApiService.getTasks().find(task => task.id === entry.id) as (EditorialTask & { deletedAt?: string | null }) | undefined;
      if (!task || task.deletedAt || (assignedOnly() && !taskAssignedTo(task, user.id))) return null;
      return task.title;
    }
    case 'bulletin': return ApiService.getBulletins().find(bulletin => bulletin.id === entry.id)?.title ?? null;
    case 'card': {
      const card = ApiService.getCard(entry.id);
      return card && (!assignedOnly() || cardAssignedTo(card, user.id)) ? card.title : null;
    }
  }
}
