import { describe, expect, it } from 'vitest';
import { isKnownScreen, parsePath, routeToPath, sameScreenAddress } from '../../src/services/router';

describe('Work Focus navigation', () => {
  it('keeps bookmarked focus details and source records addressable', () => {
    expect(isKnownScreen('work-focus')).toBe(true);
    expect(routeToPath({ nav: 'work-focus', focusId: 'focus-sports' })).toBe('/work-focus/focus-sports');
    expect(routeToPath({ nav: 'work-log', focusId: 'entry-12' })).toBe('/work-log/entry-12');
    expect(routeToPath({ nav: 'work-log-reports', focusId: 'entry-12' })).toBe('/work-log-reports/entry-12');
    const address = '/bulletins/bulletin-22?story=story-42';
    expect(routeToPath({ nav: 'bulletins', bulletinId: 'bulletin-22', bulletinStoryId: 'story-42' })).toBe(address);
    expect(parsePath(address)).toMatchObject({ view: 'bulletins', id: 'bulletin-22', bulletinStoryId: 'story-42' });
    expect(sameScreenAddress(address, '/bulletins/bulletin-22')).toBe(false);
  });
});
