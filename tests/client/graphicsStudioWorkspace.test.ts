import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { GraphicsStudioDraftPilot } from '../../src/components/media/GraphicsStudioDraftPilot';
import { GraphicsStudioWorkflow } from '../../src/components/media/GraphicsStudioWorkflow';
import { GraphicsTemplateEditor, lowerThird } from '../../src/components/media/GraphicsTemplateEditor';
import { MidoneCgPreviewStage } from '../../src/components/media/MidoneCgPreviewStage';

vi.mock('../../src/hooks/useUiStyle', () => ({ useUiStyle: () => ({ isMidone: true }) }));

it('waits for the designer policy without showing the wrong editor, opening a project or loading a sample', () => {
  const html = renderToStaticMarkup(createElement(GraphicsStudioDraftPilot, { graphicsLeave: { current: null } }));
  expect(html).toContain('dir="rtl"');
  expect(html).toContain('جارٍ تجهيز مساحة التصميم');
  expect(html).not.toContain('تحرير القالب');
  expect(html.indexOf('id="graphics-design-heading"')).toBeLessThan(html.indexOf('id="graphics-drafts-heading"'));
  expect(html.indexOf('id="graphics-drafts-heading"')).toBeLessThan(html.indexOf('id="graphics-library-heading"'));
  expect(html).not.toContain('id="graphics-review-heading"');
  expect(html).not.toContain('aria-controls="graphics-review-heading"');
  expect(html).not.toContain('<iframe');
  expect(html).not.toContain('تجهيز نسخة للمحرّر');
  expect(html).not.toContain('اسم ضيف تجريبي');
});

it('retains the full native editor for earlier documents and installations without Studio', () => {
  const html = renderToStaticMarkup(createElement(GraphicsTemplateEditor, {
    doc: lowerThird(), busy: false, dirty: false, onChange: () => {}, onSave: () => {},
  }));
  expect(html).toContain('تحرير القالب');
  expect(html).toContain('الخط الزمني');
  expect(html).toContain('aria-label="طبقات التصميم"');
  expect(html).toContain('aria-label="خصائص الطبقة"');
  expect(html).toContain('aria-label="خلفية البروفة"');
  expect(html).toContain('نص المعاينة');
  expect(html.indexOf('aria-label="طبقات التصميم"')).toBeLessThan(html.indexOf('aria-label="أدوات اللوحة"'));
  expect(html.indexOf('aria-label="أدوات اللوحة"')).toBeLessThan(html.indexOf('aria-label="خصائص الطبقة"'));
  expect(html).not.toContain('<iframe');
  expect(html).not.toContain('تجهيز نسخة للمحرّر');
  expect(html).not.toContain('اسم ضيف تجريبي');
});

it('provides direct access to each authorized section for a designer with review permission', () => {
  const html = renderToStaticMarkup(createElement(GraphicsStudioDraftPilot, {
    graphicsLeave: { current: null }, reviewer: { id: 'r', role: 'ADMIN' },
  }));
  for (const section of ['design', 'drafts', 'review', 'library']) {
    const id = 'graphics-' + section + '-heading';
    expect(html).toContain('aria-controls="' + id + '"');
    expect(html).toContain('id="' + id + '"');
  }
});

it('keeps the reviewer workspace independent of both editors and the optional sample', () => {
  const html = renderToStaticMarkup(createElement(GraphicsStudioWorkflow, { reviewer: { id: 'r', role: 'EDITOR' } }));
  expect(html).toContain('بانتظار المراجعة');
  expect(html).toContain('القوالب المعتمدة');
  expect(html).not.toContain('تحرير القالب');
  expect(html).not.toContain('مسوداتي في الجرافيك');
  const sample = renderToStaticMarkup(createElement(MidoneCgPreviewStage));
  expect(sample).toContain('aria-expanded="false"');
  expect(sample).not.toContain('اسم ضيف تجريبي');
});
