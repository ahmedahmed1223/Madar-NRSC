import { useMemo } from 'react';
import { useCollection } from '../../hooks/useCollection';
import { usePresenterPaces } from '../../hooks/usePresenterPaces';
import { apiService } from '../../services/api';
import { bulletinTiming, type BulletinStory } from '../../shared/bulletins';
import { storyPresenter } from '../../shared/bulletinReadiness';
import { presenterKey } from '../../shared/presenterTiming';
import type { Episode } from '../../types';

/** Keep display-only forecasts identical at the desk and in the studio. Never change the as-run log. */
export function useAirDisplayTiming(show?: Episode) {
  const paces = usePresenterPaces();
  const isBulletin = show && 'kind' in show && show.kind === 'bulletin';
  const bulletins = useCollection(['bulletins'], () => apiService.getBulletins());
  const stories = useCollection(['bulletinStories'], () => apiService.getBulletinStories());
  const bulletin = isBulletin ? bulletins.find(b => b.id === show.id) : undefined;
  const bulletinStories = useMemo(() => bulletin ? stories.filter(story => story.bulletinId === bulletin.id) : [], [stories, bulletin]);
  const bulletinPace = (story: BulletinStory) => bulletin?.readingWpm ??
    paces.get(presenterKey(bulletin ? storyPresenter(bulletin, story) : story.anchorName))?.wpm;
  const bulletinPlan = useMemo(() => bulletin && bulletinTiming(bulletin, bulletinStories, bulletinPace), [bulletin, bulletinStories, paces]);
  const episode = useMemo(() => bulletinPlan ? {
    ...show,
    rundown: show.rundown.map(segment => {
      // A live story floated after take can finish under the director's control.
      const row = bulletinPlan.rows.get(segment.id);
      return row ? { ...segment, durationSeconds: row.duration } : segment;
    }),
  } : show, [bulletinPlan, show]);
  return { episode, paces, isBulletin, bulletin, bulletinStories, bulletinPlan };
}
