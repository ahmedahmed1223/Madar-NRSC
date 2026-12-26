import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { PlanReview } from '../../src/components/autoGraphics/DataPanel';
import { deliveryStatus } from '../../src/components/autoGraphics/VideoDelivery';
import { fromBrief, sample } from '../../src/components/autoGraphics/project';

vi.mock('../../src/services/api', () => ({ apiService: {} }));
vi.mock('../../src/services/dataStore', () => ({ dataStore: {} }));
vi.mock('../../src/services/mediaUpload', () => ({}));
vi.mock('../../src/components/media/graphicsStudioNavigation', () => ({}));

test('review shows timing and data and blocks replacing the project until a source is supplied', () => {
  const draft = fromBrief({ ...sample, prompt: 'اتجاه «الزوار» في ١٧ ثانية\nأمس: ٥\nاليوم: ١٣' });
  const apply = vi.fn();
  const render = (source: string) => renderToStaticMarkup(createElement(PlanReview,
    { draft: { ...draft,source }, apply, cancel: vi.fn() }));
  const pending = render('');
  expect(pending).toContain('الاتجاه');
  expect(pending).toContain('اليوم ١٣');
  expect(pending).toContain('أدخل مصدر المادة قبل الاعتماد.');
  expect(pending).toMatch(/disabled="">اعتماد الخطة/);
  expect(render('التقرير')).not.toMatch(/disabled="">اعتماد الخطة/);
  expect(apply).not.toHaveBeenCalled();
});

test('an idle queue needs an explicit refusal before retry and the uploaded URL before success', () => {
  const idle = { ok:true };
  const url = '/api/v1/media/files/test';
  expect(deliveryStatus({ok:false,pending:true},true,false,undefined,url)).toBe('pending');
  expect(deliveryStatus(idle,false,false,undefined,url)).toBe('pending');
  expect(deliveryStatus(idle,false,true,undefined,url)).toBe('refused');
  expect(deliveryStatus(idle,true,true,undefined,url)).toBe('pending');
  expect(deliveryStatus({ok:false},false,false,undefined,url)).toBe('refused');
  expect(deliveryStatus(idle,false,true,{ fileUrl: url },url)).toBe('saved');
  expect(deliveryStatus(idle,false,false,{ url: '/other' },url)).toBe('pending');
});
