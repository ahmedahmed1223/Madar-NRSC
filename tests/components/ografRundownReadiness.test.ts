import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { OgrafReadinessPanel, readOgrafPreview } from '../../src/components/bulletins/OgrafReadinessPanel';
import { OgrafRundownSummary } from '../../src/components/bulletins/OgrafRundownSummary';
import { OgrafControlDownloads } from '../../src/components/bulletins/OgrafControlDownloads';
import { rundownBreakdown, selectOgrafStories, storyGraphicsStatus } from '../../src/components/bulletins/ografRundownReadiness';
import { dataStore } from '../../src/services/dataStore';
import type { Bulletin, BulletinStory } from '../../src/shared/bulletins';

const bulletin = { id: 'desk', approvalSteps: [{ id: 'sign', kind: 'CHIEF' }] } as Bulletin;
const reference = { candidateId: 'template', revision: 3 };
const primary = { id: 'primary', reference, values: [{ key: 'name', text: 'ريم' }], startMs: 500, durationMs: 1500 };
const guest = { id: 'guest', layer: 0, reference, values: [{ key: 'name', text: 'مريم' }] };
const hidden = { ...guest, id: 'hidden', hidden: true, values: [{ key: 'name', text: 'أحمد' }] };
const story = { id: 'one', rank: 3, bulletinId: 'desk', slug: 'متابعة', status: 'APPROVED', approvedById: 'editor',
  approvedAt: '2026-01-01', approvals: [{ stepId: 'sign' }], approvedOgraf: reference,
  approvedOgrafUsage: { mode: 'timed', inMs: 500, outMs: 2000, uploadId: 'video', values: primary.values },
  ografInstances: [hidden, { ...guest, hidden: false }] } as BulletinStory;
const manifest = { schemaVersion: 1, purpose: 'REHEARSAL_ONLY', bulletinId: 'desk', version: 4, snapshot: 'f'.repeat(64),
  designs: [{ format: 'madar-template-v1' }], rundown: [{ storyId: 'one', version: 7, slug: 'متابعة', cues: [primary, guest] }] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('counts appearances once, omits other bulletins and deleted stories, and selects signed stories by rank', () => {
  const stories = [story,
    { ...story, id: 'first', rank: 1, ografInstances: [] },
    { ...story, id: 'draft', status: 'DRAFT' as const },
    { ...story, id: 'signature', approvals: [] },
    { ...story, id: 'stamp', approvedById: undefined },
    { ...story, id: 'killed', killed: true },
    { ...story, id: 'floated', floated: true },
    { ...story, id: 'invisible', approvedOgraf: null, approvedOgrafUsage: null, ografInstances: [hidden] },
    { ...story, id: 'deleted', deletedAt: '2026-01-01' },
    { ...story, id: 'other', bulletinId: 'another' }];
  expect(selectOgrafStories(bulletin, stories).map(item => item.id)).toEqual(['first', 'one']);
  expect(stories[0]).toBe(story);
  const { counts, omissions } = rundownBreakdown(bulletin, stories);
  expect(counts).toEqual({ eligible: 3, hidden: 7, pending: 6, excluded: 4 });
  expect(omissions[0].cues).toEqual([hidden]);
  expect(omissions.map(item => item.reason)).toEqual(['', 'القصة مسوّدة', 'بانتظار اعتماد مدير التحرير',
    'لم يكتمل توثيق اعتماد القصة', 'القصة مستبعدة', 'القصة عائمة', '']);
  expect(storyGraphicsStatus(bulletin, { ...story, approvedAt: undefined }).state).toBe('pending');
  const markup = renderToStaticMarkup(createElement(OgrafReadinessPanel, { bulletin, stories, loadNames: vi.fn(), names: undefined, previewScope: undefined }));
  expect(markup).toContain('بانتظار الاعتماد 6');
  expect(markup).toContain('مستبعد 4');
  expect(markup).not.toContain('أحمد');
});

it('shows pinned names, values, layer zero and timings in RTL without substituting a newer revision', () => {
  const markup = renderToStaticMarkup(createElement(OgrafRundownSummary, { source: story, reason: 'القصة عائمة',
    names: new Map([['template:3', 'ضيوف'], ['template:4', 'نسخة أخرى']]) }));
  for (const expected of ['dir="rtl"', 'جرافيك · 3 · مخفي 1', 'القالب الأساسي', 'ريم', 'مريم', 'أحمد',
    'طبقة 0', 'من 0.5 إلى 2 ث', 'ضيوف', 'القصة عائمة']) expect(markup).toContain(expected);
  expect(markup).not.toContain('نسخة أخرى');
  expect(renderToStaticMarkup(createElement(OgrafRundownSummary, { source: {} }))).toBe('');
});

function setupPreview(cues: object[] = [primary, guest]) {
  const fetch = vi.fn(async () => Response.json({ data: { ...manifest, rundown: [{ ...manifest.rundown[0], cues }] } }));
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(dataStore, 'confirmedRow').mockImplementation((c, id) => ({ id, c, p: 1, d: {}, v: c === 'bulletins' ? 4 : 7 }));
  return fetch;
}

const read = () => readOgrafPreview(bulletin, [story], new AbortController().signal);

it('flags a primary layer conflict before preview and prevents a partial handoff', async () => {
  const stories = [{ ...story, ografInstances: [{ ...guest, hidden: false, startMs: 1999, durationMs: 500 }] }];
  const fetch = setupPreview();
  const summary = renderToStaticMarkup(createElement(OgrafRundownSummary, { source: stories[0] }));
  const downloads = renderToStaticMarkup(createElement(OgrafControlDownloads, { bulletin, stories }));
  const readiness = renderToStaticMarkup(createElement(OgrafReadinessPanel,
    { bulletin, stories, loadNames: vi.fn(), names: undefined, previewScope: undefined }));
  expect(summary).toContain('القالب الأساسي على الطبقة 0');
  expect(downloads).toContain('راجع توقيت قصة «متابعة»');
  expect(downloads.match(/disabled=""/g)).toHaveLength(2);
  expect(readiness).toContain('تعذّر الترتيب بسبب التوقيت');
  await expect(readOgrafPreview(bulletin, stories, new AbortController().signal)).rejects.toThrow('القالب الأساسي على الطبقة 0');
  expect(fetch).not.toHaveBeenCalled();
});

it('previews only server-verified visible cues without documents, downloads or control commands', async () => {
  const fetch = setupPreview();
  const result = await read();
  expect(result.rows).toEqual([{ storyId: 'one', slug: 'متابعة', cues: [primary, guest] }]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/v1/bulletins/desk/ograf-rundown?version=4',
    expect.objectContaining({ cache: 'no-store', redirect: 'error', credentials: 'same-origin' }));
});

it.each([
  { cues: [guest, primary] },
  { cues: [primary, hidden] },
  { cues: [primary, { ...guest, hidden: true }] },
  { cues: [{ ...primary, durationMs: 100 }, guest] },
  { cues: [primary, { ...guest, reference: { ...reference, revision: 4 } }] },
  { cues: [primary, { ...guest, values: hidden.values }] },
])('rejects a mismatched sequence even with matching story versions (#$#)', async ({ cues }) => {
  setupPreview(cues);
  await expect(read()).rejects.toThrow('تغيّر ترتيب الجرافيك');
});

it('blocks pending writes and rechecks versions after the response', async () => {
  const fetch = setupPreview();
  vi.spyOn(dataStore, 'hasPendingWrite').mockReturnValueOnce(true);
  await expect(read()).rejects.toThrow('انتظر اكتمال حفظ');
  expect(fetch).not.toHaveBeenCalled();
  const pending = read();
  vi.mocked(dataStore.confirmedRow).mockReturnValue(null);
  await expect(pending).rejects.toThrow('تغيّرت النشرة أثناء التحقق');
});
