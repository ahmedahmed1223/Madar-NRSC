import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorialStage } from '../../src/components/common/EditorialStage';
import { FieldModeDashboard } from '../../src/components/dashboard/FieldModeDashboard';
import { NEWS_STATUS_LABELS } from '../../src/shared/newsWorkflow';
import type { NewsItem, NewsStatus } from '../../src/types';

afterEach(() => vi.unstubAllGlobals());

it('marks only the active editorial step and does not mistake a local approval for confirmation', () => {
  for (const status of Object.keys(NEWS_STATUS_LABELS) as NewsStatus[]) {
    const html = renderToStaticMarkup(createElement(EditorialStage, { kind: 'news', status, pending: true }));
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html.match(/aria-current="step"[^>]*>([^<]*)</)?.[1]).toBe('محليًا · ' + NEWS_STATUS_LABELS[status]);
  }
});

it('distinguishes a returned script from a removed one and never infers an airing', () => {
  const story = { kind: 'story', status: 'DRAFT', returned: true, holder: 'محرر المناوبة' } as const;
  const html = renderToStaticMarkup(createElement(EditorialStage, story));
  expect(html).toContain('مُعادة للتعديل');
  expect(html).toContain('محرر المناوبة');
  expect(html).not.toContain('على الهواء');
  const killed = renderToStaticMarkup(createElement(EditorialStage, { ...story, killed: true }));
  expect(killed).toContain('مستبعدة من النشرة');
  expect(killed).not.toContain('مُعادة للتعديل');
});

it('shows only the enabled field actions, uses the station day and counts each linked alert once', () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'madar-field-mode:current' ? 'on' : null });
  const at = '2026-12-20T23:15:00Z';
  const props = {
    scope: 'current', today: '2026-12-21', zone: 'Asia/Gaza', navigate: vi.fn(), report: true, upload: false,
    breaking: [{ id: 'bar', newsId: 'a', title: 'مادة', startedAt: at, isActive: true, priority: 'HIGH' as const, expiresAt: '', createdBy: 'author' }],
    reports: ['a', 'b', 'c'].map(id => ({ id, isBreaking: true, createdAt: id === 'c' ? '2026-12-20T16:00:00Z' : at } as NewsItem)),
  };
  const html = renderToStaticMarkup(createElement(FieldModeDashboard, props));
  expect(html).toMatch(/عواجل اليوم\s*<span[^>]*>2</);
  expect(html).toContain('خبر سريع');
  expect(html).not.toContain('مهامي العاجلة');
  expect(html).not.toContain('مواعيد البث');
  expect(renderToStaticMarkup(createElement(FieldModeDashboard, { ...props, scope: 'other' }))).not.toContain('عواجل اليوم');
  expect(renderToStaticMarkup(createElement(FieldModeDashboard, { ...props, report: false }))).toBe('');
});
