import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StoryGraphicsPreview } from '../../src/components/bulletins/StoryGraphicsPreview';
import type { ApprovedDefinition } from '../../src/components/bulletins/ApprovedOgrafFields';
import type { OgrafInstance } from '../../src/shared/ografInstances';
import { OgrafInstancesEditor } from '../../src/components/bulletins/OgrafInstancesEditor';
import { OgrafSequence } from '../../src/components/bulletins/OgrafSequence';
import { adjustTiming, timingConflicts } from '../../src/components/bulletins/OgrafTimingTrack';
import { graphicFieldChoices, linkedGraphicVideos, sourceValue } from '../../src/components/bulletins/ografInstanceDraft';
import { OgrafCueList } from '../../src/components/bulletins/OgrafRundownSummary';
import type { MediaFile } from '../../src/types';

const item: OgrafInstance = { id: 'cue-1', layer: 3, startMs: 12000, durationMs: 8000, hidden: false,
  reference: { candidateId: 'candidate', revision: 3 }, values: [{ key: 'guest', text: 'ليلى مراد' }] };
const definition: ApprovedDefinition = { fields: [], document: { schemaVersion: 1, name: 'تعريف ضيف', aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', field: 'guest', value: 'الاسم', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 72, width: 1600, height: 100, x: 100, y: 820, startMs: 0, endMs: 3000 }] } };
const render = (uploadId?: string, selected = item, duration = 95) => renderToStaticMarkup(createElement(StoryGraphicsPreview,
  { items: [selected], selected, definition, duration, workspace: { uploadId }, onSelect: vi.fn() }));

it('shows the selected values over the library upload and bounds the preview by the clip duration', () => {
  const html = render('video-a');
  for (const text of ['معاينة فوق الفيديو', 'src="/api/v1/media/files/video-a"', 'ليلى مراد', 'من 12 إلى 20 ث', 'max="8000"']) {
    expect(html).toContain(text);
  }
  expect(render('video-a', item, 15)).toContain('max="3000"');
  expect(render('video-a', item, 10)).not.toContain('ليلى مراد');
});

it('does not load external URLs, hidden graphics, or execute a non-native template', () => {
  for (const id of [undefined, '../other', 'https://provider.invalid/clip.mp4', 'foo?bar']) {
    expect(render(id)).not.toContain('<video');
    expect(render(id)).toContain('ليلى مراد');
  }
  expect(render('video-a', { ...item, hidden: true })).not.toContain('ليلى مراد');
  const external = renderToStaticMarkup(createElement(StoryGraphicsPreview,
    { items: [item], selected: item, definition: { fields: [] }, workspace: {}, onSelect: vi.fn() }));
  expect(external).toContain('بروفة القالب الخارجي');
  expect(external).not.toContain('<iframe');
});

it('keeps read-only timing visible without displaying mutation controls', () => {
  const renderEditor = (editable: boolean) => renderToStaticMarkup(createElement(OgrafInstancesEditor, {
    items: [item], context: 'story', workspace: {}, editable, sources: { title: 'القصة' }, onChange: vi.fn(), onReadiness: vi.fn(),
  }));
  const locked = renderEditor(false);
  expect(locked).toContain('بيانات الظهور');
  expect(locked).toContain('readOnly');
  for (const action of ['إضافة جرافيك', 'تكرار العنصر', 'إخفاء العنصر', 'إزالة العنصر']) {
    expect(locked).not.toContain(action);
    expect(renderEditor(true)).toContain(action);
  }
});

it('identifies every nested conflict, ignoring manual, hidden, adjacent and different-layer cues', () => {
  const conflicts = timingConflicts([item,
    { ...item, id: 'nested', startMs: 12001, durationMs: 500 },
    { ...item, id: 'later', startMs: 19000, durationMs: 1000 },
    { ...item, id: 'next', startMs: 20000 },
    { ...item, id: 'manual', startMs: undefined },
    { ...item, id: 'other', layer: 1 },
    { ...item, id: 'hidden', hidden: true },
  ]);
  expect([...conflicts]).toEqual(['cue-1', 'nested', 'later']);
});

it('marks the affected editor row when a timed primary cue occupies layer zero', () => {
  const primaryTiming = { mode: 'timed' as const, inMs: 5000, outMs: 12001 };
  const items = [{ ...item, layer: 0 }];
  expect([...timingConflicts(items, primaryTiming)]).toEqual([item.id]);
  expect(timingConflicts(items, { ...primaryTiming, outMs: 12000 }).size).toBe(0);
  const html = renderToStaticMarkup(createElement(OgrafInstancesEditor, {
    items, primaryTiming, context: 'story', workspace: {}, editable: true, sources: { title: 'القصة' },
    onChange: vi.fn(), onReadiness: vi.fn(),
  }));
  expect(html).toContain('القالب الأساسي على الطبقة 0');
  expect(html).toContain('تعارض على الطبقة');
});

it('renders the timed primary under the additional cues and excludes hidden/manual cues from rehearsal', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  try {
    const primary = { ...item, id: 'primary', startMs: 0, durationMs: 5000, layer: 0,
      values: [{ key: 'guest', text: 'الاسم الأساسي' }] };
    const extra = { ...item, startMs: 0, durationMs: 2000 };
    const html = renderToStaticMarkup(createElement(OgrafSequence, { primary, items: [
      extra, { ...item, id: 'hidden', hidden: true }, { ...item, id: 'manual', startMs: undefined },
    ], definitions: { 'candidate:3': definition } }));
    expect(html).toContain('2 عناصر مؤقّتة');
    expect(html).toContain('max="5000"');
    expect(html).toContain('الاسم الأساسي');
    expect(html.indexOf('ليلى مراد')).toBeGreaterThan(html.indexOf('الاسم الأساسي'));
  } finally { vi.unstubAllGlobals(); }
});

it('preserves duration on move and start on resize, including clip edges', () => {
  const timing = { startMs: 1000, durationMs: 2000 };
  expect(adjustTiming(timing, 'move', -2100)).toEqual({ startMs: 0, durationMs: 2000 });
  expect(adjustTiming(timing, 'move', 8100, 4000)).toEqual({ startMs: 2000, durationMs: 2000 });
  expect(adjustTiming(timing, 'resize', -3000)).toEqual({ startMs: 1000, durationMs: 1 });
  expect(adjustTiming(timing, 'resize', 4000, 4000)).toEqual({ startMs: 1000, durationMs: 3000 });
  expect(render()).not.toContain('data-resize');
});

it('offers valid editorial values, respects manual overrides and avoids truncation', () => {
  const field = { key: 'programName', label: 'البرنامج', minLength: 2, maxLength: 12, required: true };
  const sources = { title: 'عنوان أطول من الحد بكثير', program: 'نافذة', editor: ' ليلى\nعلي ', guest: 'س', writer: 'نجيب' };
  expect(graphicFieldChoices(field, sources).map(choice => choice.text)).toEqual(['ليلى علي', 'نجيب', 'نافذة']);
  expect(sourceValue(field, sources)).toBe('نافذة');
  expect(sourceValue(field, { ...sources, mappings: [{ key: field.key, source: 'manual' }] })).toBeUndefined();
});

it('offers only attached private-library video endpoints once, in attachment order, without initiating a download', () => {
  const files = ['a', 'b', 'unlinked', 'removed', 'outside', 'image', 'private', 'trash', 'duplicate'].map(id => ({
    id, title: id, fileUrl: id === 'outside' ? 'https://example.invalid/file' : '/api/v1/media/files/' + (id === 'duplicate' ? 'b' : id),
    deletedAt: id === 'removed' ? '2026' : undefined, trashedAt: id === 'trash' ? '2026' : undefined,
    privateMessageMedia: id === 'private', mediaType: id === 'image' ? 'IMAGE' : 'VIDEO',
  })) as unknown as MediaFile[];
  const videos = linkedGraphicVideos(files, ['b', 'a', 'a', 'removed', 'outside', 'image', 'private', 'trash', 'duplicate']);
  expect(videos.map(video => video.uploadId)).toEqual(['b', 'a']);
  const html = renderToStaticMarkup(createElement(StoryGraphicsPreview,
    { items: [item], selected: item, definition, workspace: { videos }, onSelect: vi.fn() }));
  expect(html).toContain('فيديو للمعاينة فقط');
  expect(html).not.toContain('<video');
});

it('offers rundown preview only for visible items in an authorised scope', () => {
  const renderList = (previewScope?: string) => renderToStaticMarkup(createElement(OgrafCueList,
    { cues: [item, { ...item, id: 'hidden', hidden: true }], previewScope }));
  expect(renderList()).not.toContain('معاينة الجرافيك');
  expect(renderList('station')).toContain('معاينة الجرافيك 1');
  expect(renderList('station')).not.toContain('معاينة الجرافيك 2');
});
