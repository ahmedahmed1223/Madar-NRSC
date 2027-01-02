import { describe, expect, it } from 'vitest';
import { moduleForScreen } from '../../src/shared/moduleAccess';
import { SETTINGS_SECTIONS } from '../../src/shared/settingsNavigation';
import { splitMessageFocus } from '../../src/shared/chat';
import { isKnownScreen, notificationAddress, parsePath, routeToPath, sameScreenAddress, screenTitle } from '../../src/services/router';

describe('screen ⇄ address mapping', () => {
  it('consumes the new work-log shortcut without adding a second history entry or changing record links', () => {
    expect(parsePath('/work-log/new')).toMatchObject({ view: 'work-log', id: 'new' });
    expect(routeToPath({ nav: 'work-log', focusId: 'new' })).toBe('/work-log');
    for (const focusId of ['report-today', 'work-123']) {
      expect(routeToPath({ nav: 'work-log', focusId })).toBe('/work-log/' + focusId);
    }
  });
  it('round-trips precise private and group message notification targets', () => {
    for (const channel of ['dm:usr-2:usr-3', 'grp:desk-night', 'desk-local-custom']) {
      const focusId = channel + '/entry/msg-assigned-1';
      const path = '/messages/' + encodeURIComponent(channel) + '/entry/msg-assigned-1';
      expect(parsePath(path)).toEqual({ view: 'messages', id: focusId });
      expect(routeToPath({ nav: 'messages', focusId })).toBe(path);
    }
    expect(parsePath('/messages/dm%3Ausr-2%3Ausr-3/entry/%2Fprivate').id).toBe('dm:usr-2:usr-3');
    expect(splitMessageFocus('dm:usr-2:usr-3/entry/msg-assigned-1').messageId).toBeUndefined();
  });
  it('round-trips the separate HR workspace and its planning-module gate', () => {
    expect(isKnownScreen('hr')).toBe(true);
    expect(routeToPath({ nav: 'hr' })).toBe('/hr');
    expect(parsePath('/hr')).toEqual({ view: 'hr', id: null });
    expect(screenTitle('hr')).toBe('الموارد البشرية · مدار');
    expect(moduleForScreen('hr')).toBe('planning');
  });
  it('gives every screen and item its own address', () => {
    expect(routeToPath({ nav: 'dashboard' })).toBe('/');
    expect(routeToPath({ nav: 'settings' })).toBe('/settings');
    expect(routeToPath({ nav: 'news-editor', newsId: 'nws-1' })).toBe('/news/nws-1');
    expect(routeToPath({ nav: 'news-editor' })).toBe('/news/new');
    expect(routeToPath({ nav: 'episode-workspace', episodeId: 'ep 2' })).toBe('/episodes/ep%202');
    expect(routeToPath({ nav: 'program-detail', programId: 'p1' })).toBe('/programs/p1');
    expect(routeToPath({ nav: 'bulletins', bulletinId: 'b1' })).toBe('/bulletins/b1');
    expect(routeToPath({ nav: 'bulletins' })).toBe('/bulletins');
    expect(routeToPath({ nav: 'diary', focusId: 'd1' })).toBe('/diary/d1');
    // Focus ids only belong in the address of screens that highlight them.
    expect(routeToPath({ nav: 'tasks', focusId: 't1' })).toBe('/tasks/t1');
    expect(routeToPath({ nav: 'requests', focusId: 'r1' })).toBe('/requests/r1');
  });

  it('round-trips every settings section and preserves the existing work-log address', () => {
    for (const section of SETTINGS_SECTIONS) {
      const path = routeToPath({ nav: 'settings', focusId: section });
      expect(path).toBe('/settings/' + (section === 'workLog' ? 'work-log' : section));
      expect(parsePath(path)).toEqual(section === 'workLog'
        ? { view: 'work-log-settings', id: null } : { view: 'settings', id: section });
    }
    expect(parsePath('/settings/station/unknown')).toEqual({ view: 'settings', id: null });
    expect(routeToPath({ nav: 'settings', focusId: 'unknown' })).toBe('/settings');
  });

  it('round-trips report sections and rejects unsupported or malformed nested report routes', () => {
    for (const section of ['custom', 'quality', 'hr', 'work-log', 'work-focus', 'ai']) {
      const path = '/reports/' + section;
      expect(routeToPath({ nav: 'reports', focusId: section })).toBe(path);
      expect(parsePath(path)).toEqual({ view: 'reports', id: section });
      expect(sameScreenAddress('/reports', path)).toBe(false);
    }
    expect(routeToPath({ nav: 'reports', focusId: 'unknown' })).toBe('/reports');
    expect(parsePath('/reports/hr/unexpected')).toEqual({ view: 'reports', id: null });
    expect(parsePath('/reports/unknown')).toEqual({ view: 'reports', id: null });
  });

  it('reads addresses back, round-tripping ids', () => {
    expect(parsePath('/')).toEqual({ view: 'dashboard', id: null });
    expect(parsePath('/news/nws-1')).toEqual({ view: 'news', id: 'nws-1' });
    expect(parsePath('/episodes/ep%202?x=1')).toEqual({ view: 'episodes', id: 'ep 2' });
    expect(parsePath('/bad/%E0%A4%A')).toEqual({ view: 'bad', id: '%E0%A4%A' });
    expect(isKnownScreen('settings')).toBe(true);
    expect(isKnownScreen('nope')).toBe(false);
  });

  it('preserves the dashboard queue when opening and closing an item', () => {
    expect(routeToPath({ nav: 'tasks', workQueue: 'late' })).toBe('/tasks?queue=late');
    expect(parsePath('/cards/card-1?queue=blocked')).toEqual({ view: 'cards', id: 'card-1', workQueue: 'blocked' });
    expect(sameScreenAddress('/tasks?queue=late', '/tasks?queue=mine')).toBe(false);
    expect(parsePath('/tasks?queue=other')).toEqual({ view: 'tasks', id: null });
    expect(parsePath('/reports?queue=late')).toEqual({ view: 'reports', id: null });
  });

  it('titles the tab by item and screen', () => {
    expect(screenTitle('news-editor', 'عنوان')).toBe('عنوان · محرر الخبر · مدار');
    expect(screenTitle('settings')).toBe('الإعدادات · مدار');
  });
  it('round-trips an exact handover and the system monitor', () => {
    const route = routeToPath({ nav: 'roster', focusId: 'handover/shift:one' });
    expect(route).toBe('/roster/handover/shift%3Aone');
    expect(parsePath(route)).toEqual({ view: 'roster', id: 'handover/shift:one' });
    expect(parsePath('/roster/handover/%2Fprivate')).toEqual({ view: 'roster', id: 'handover' });
    expect(routeToPath({ nav: 'settings', focusId: 'monitor' })).toBe('/settings/monitor');
    expect(routeToPath({ nav: 'settings', focusId: 'workLog' })).toBe('/settings/work-log');
    expect(routeToPath({ nav: 'work-log-settings' })).toBe('/settings/work-log');
    expect(parsePath('/settings/work-log')).toEqual({ view: 'work-log-settings', id: null });
  });
  it('opens graphics settings and keeps the selected monitoring station in the address', () => {
    expect(routeToPath({ nav: 'settings', focusId: 'cg' })).toBe('/settings/cg');
    expect(parsePath('/settings/cg')).toEqual({ view: 'settings', id: 'cg' });
    expect(parsePath('/cg-settings')).toEqual({ view: 'settings', id: 'cg' });
    expect(routeToPath({ nav: 'monitor-room', focusId: 'beirut' })).toBe('/monitor-room/beirut');
    expect(parsePath('/monitor-room/beirut')).toEqual({ view: 'monitor-room', id: 'beirut' });
  });
  it('round-trips an exact episode segment and rejects malformed nested targets', () => {
    const episode = { nav: 'episode-workspace', episodeId: 'ep-2' };
    const path = routeToPath({ ...episode, episodeSegmentId: 'segment:two' });
    expect(path).toBe('/episodes/ep-2/segments/segment%3Atwo');
    expect(parsePath(path)).toEqual({ view: 'episodes', id: 'ep-2', episodeSegmentId: 'segment:two' });
    expect(parsePath('/episodes/ep-2/segments/%2Fprivate')).toEqual({ view: 'episodes', id: 'ep-2' });
    expect(parsePath('/episodes/ep-2/segments/segment-1/other')).toEqual({ view: 'episodes', id: 'ep-2' });
    expect(routeToPath({ ...episode, episodeSegmentId: '../private' })).toBe('/episodes/ep-2');
  });
  it('round-trips supported episode stages as routing state without changing segment links', () => {
    const episode = { nav: 'episode-workspace', episodeId: 'ep-102' };
    for (const stage of ['plan', 'rundown', 'questions', 'guests', 'script'] as const) {
      const path = routeToPath({ ...episode, episodeStage: stage });
      expect(path).toBe('/episodes/ep-102?stage=' + stage);
      expect(parsePath(path + '&view=compact#heading')).toEqual({ view: 'episodes', id: 'ep-102', episodeStage: stage });
      expect(sameScreenAddress(path, '/episodes/ep-102')).toBe(false);
      expect(sameScreenAddress(path, path + '&view=compact#heading')).toBe(true);
    }
    expect(sameScreenAddress('/episodes/ep-102?stage=guests', '/episodes/ep-102?stage=script')).toBe(false);
    expect(parsePath('/episodes/ep-102/segments/seg-1?stage=script')).toEqual({
      view: 'episodes', id: 'ep-102', episodeSegmentId: 'seg-1',
    });
    expect(routeToPath({ ...episode, episodeStage: 'script', episodeSegmentId: 'seg-1' })).toBe('/episodes/ep-102/segments/seg-1');
  });

  it('ignores unsupported, duplicate, and misplaced episode stages', () => {
    const ordinaryEpisode = { view: 'episodes', id: 'ep-102' };
    expect(parsePath('/episodes/ep-102?stage=notes')).toEqual(ordinaryEpisode);
    expect(parsePath('/episodes/ep-102?stage=SCRIPT')).toEqual(ordinaryEpisode);
    expect(parsePath('/episodes/ep-102?stage=script&stage=plan')).toEqual(ordinaryEpisode);
    expect(parsePath('/episodes/ep-102/not-a-stage?stage=questions')).toEqual(ordinaryEpisode);
    expect(parsePath('/episodes/%2Fprivate?stage=questions')).toEqual({ view: 'episodes', id: '/private' });
    expect(parsePath('/episodes?program=prg-1&stage=questions')).toEqual({ view: 'episodes', id: null, episodeProgramId: 'prg-1' });
    expect(parsePath('/tasks?stage=guests')).toEqual({ view: 'tasks', id: null });
  });

  it('keeps the handover tab in the roster deep link', () => {
    expect(routeToPath({ nav: 'roster', focusId: 'handover' })).toBe('/roster/handover');
    expect(parsePath('/roster/handover')).toEqual({ view: 'roster', id: 'handover' });
  });

  it('restores the news form, programme filter, request segment and selected air show', () => {
    expect(parsePath(routeToPath({ nav: 'news-editor', newsBreaking: true }))).toEqual({ view: 'news', id: 'new', newsBreaking: true });
    expect(parsePath(routeToPath({ nav: 'episodes', episodeProgramId: 'prg-1' }))).toEqual({ view: 'episodes', id: null, episodeProgramId: 'prg-1' });
    expect(parsePath(routeToPath({ nav: 'requests', focusId: 'req-1', requestSegmentId: 'seg:1' }))).toEqual({ view: 'requests', id: 'req-1', requestSegmentId: 'seg:1' });
    for (const nav of ['on-air', 'studio-screen']) {
      expect(parsePath(routeToPath({ nav, airShowId: 'ep-101' }))).toEqual({ view: nav, id: 'ep-101' });
    }
    expect(sameScreenAddress('/news/new?breaking=1', '/news/new')).toBe(false);
    expect(sameScreenAddress('/settings?storage=gdrive-connected#section', '/settings')).toBe(true);
    expect(isKnownScreen('constructor')).toBe(false);
  });

  it('retains destination parameters when opening a notification link', () => {
    const target = encodeURIComponent('/news/new?breaking=1#headline');
    expect(notificationAddress(`/?open=${target}&campaign=desk&breaking=0`)).toBe('/news/new?breaking=1&campaign=desk#headline');
    expect(notificationAddress('/?open=%2F%2Fexample.com')).toBeUndefined();
    expect(notificationAddress('not a URL')).toBeUndefined();
  });
});

it('keeps the production center route independent from subject identifiers',()=>{
  expect(parsePath('/production-center')).toEqual({view:'production-center',id:null});
  expect(routeToPath({nav:'production-center'})).toBe('/production-center');
});

it('round trips work project addresses without confusing them with media projects',()=>{
 expect(parsePath('/work-projects/project-example')).toEqual({view:'work-projects',id:'project-example'});
 expect(routeToPath({nav:'work-projects',focusId:'project-example'})).toBe('/work-projects/project-example');
});
