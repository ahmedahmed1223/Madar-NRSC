import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BulletinAirStrip, StoryAirBadge, followBulletinAir, upcomingSaveIssue } from '../../src/components/bulletins/BulletinAirStrip';
import { bulletinAsShow, type Bulletin, type BulletinStory } from '../../src/shared/bulletins';
import type { OnAirState } from '../../src/shared/onair';

const startedAt = '2026-12-28T16:00:00Z';
const bulletin: Bulletin = {
  id: 'b', anchors: [], kind: 'NEWS', title: 'المساء', date: '2026-12-28', startTime: '18:00',
  plannedSeconds: 300, status: 'ON_AIR', createdAt: startedAt, updatedAt: startedAt,
};
const rows = ['المقدمة', 'الثقافة', 'الرياضة', 'الطقس', 'الختام'].map((slug, rank): BulletinStory => ({
  id: String(rank), rank, slug, type: 'READER', script: '', bulletinId: 'b',
  status: rank === 3 ? 'READY' : 'APPROVED', createdAt: startedAt, updatedAt: startedAt,
}));
const show = bulletinAsShow(bulletin, rows);
const state: OnAirState = {
  id: 'b', episodeId: 'b', episodeTitle: 'المساء', currentSegmentId: '2', status: 'LIVE',
  startedAt, segmentStartedAt: startedAt,
  log: [{ segmentId: '0', title: 'المقدمة', startedAt, endedAt: startedAt }, { segmentId: '2', title: 'الرياضة', startedAt }],
};
const online = { connected: true, synchronized: true, mayEdit: () => true };
const onEdit = () => {};

it('renders current, next and review state with a shortcut only for permitted future stories', () => {
  const follow = followBulletinAir(show, state, online);
  const header = render(createElement(BulletinAirStrip, { follow, onEdit }));
  expect(header).toContain('الرياضة');
  expect(header).toContain('الطقس');
  expect(header).toContain('الاعتماد');
  expect(header).toContain('<button');
  const badge = (id: string) => render(createElement(StoryAirBadge, { follow, storyId: id, onEdit }));
  expect(badge('0')).toContain('أُذيعت');
  expect(badge('1')).toContain('لم تُذع');
  expect(badge('2')).toContain('على الهواء');
  for (const id of ['0', '1', '2']) expect(badge(id)).not.toContain('<button');
  for (const id of ['3', '4']) expect(badge(id)).toContain('<button');
  const locked = followBulletinAir(show, state, { ...online, mayEdit: id => id !== '3' });
  expect(render(createElement(BulletinAirStrip, { follow: locked, onEdit }))).not.toContain('<button');
  expect(render(createElement(StoryAirBadge, { follow: locked, storyId: '4', onEdit }))).toContain('<button');
  const reader = followBulletinAir(show, state, { ...online, mayEdit: undefined });
  expect(render(createElement(StoryAirBadge, { follow: reader, storyId: '4', onEdit }))).not.toContain('<button');
});

it('hides stale positions and blocks shortcut saves after disconnect, desync, take or change of session', () => {
  for (const follow of [
    followBulletinAir(show, state, { ...online, connected: false }),
    followBulletinAir(show, state, { ...online, synchronized: false }),
    followBulletinAir(show, { ...state, currentSegmentId: 'missing' }, online),
    followBulletinAir(show, { ...state, status: 'PAUSED' } as unknown as OnAirState, online),
    followBulletinAir(show, { ...state, status: 'ENDED' }, online),
  ]) {
    const header = render(createElement(BulletinAirStrip, { follow, onEdit }));
    expect(header).not.toContain('الرياضة');
    expect(header).not.toContain('<button');
    expect(upcomingSaveIssue(follow, '3', startedAt)).toBeTruthy();
    expect(upcomingSaveIssue(follow, '3', undefined)).toBeFalsy();
  }
  const valid = followBulletinAir(show, state, online);
  expect(upcomingSaveIssue(valid, '3', startedAt)).toBeFalsy();
  expect(upcomingSaveIssue(valid, '2', startedAt)).toBeTruthy();
  expect(upcomingSaveIssue(valid, '3', 'another')).toBeTruthy();
});
