import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { reconcileBulletinStory, restoreBulletinStoryDraft } from '../../src/server/bulletinStoryVersions';
import { bulletinAsShow, bulletinStoryPresentation, isOovGraphic, storyContentChanged, storyError, type BulletinStory } from '../../src/shared/bulletins';

const story: BulletinStory = {
  id: 'bst-graphic-copy', bulletinId: 'bul-demo-main', slug: 'تقرير', rank: 9000, type: 'VO',
  script: 'نص المذيع', directorNotes: 'تعليمات الإخراج', graphics: [{ kind: 'TITLE', lines: ['شارة البث'] }],
  status: 'READY', createdAt: '2026-11-01T13:00:00Z', updatedAt: '2026-11-01T13:00:00Z',
};
const copy = '  ١٢ مدرسة\n\nالمرحلة الأولى ٢٠٢٦  \n';

it('recognizes a station OOVGRAPH code or name without opening every VO story', () => {
  expect(isOovGraphic(bulletinStoryPresentation(story))).toBe(false);
  expect(isOovGraphic(bulletinStoryPresentation(story, { bulletinStoryCodes: { VO: 'OOVGRAPH' } }))).toBe(true);
  const variant = { id: 'bsk-local', base: 'VO' as const, name: 'Oov Graph' };
  expect(isOovGraphic(bulletinStoryPresentation({ ...story, storyKindId: variant.id }, { bulletinStoryKinds: [variant] }))).toBe(true);
});

it('validates plain montage text without changing stories with no copy', () => {
  expect(storyError({ ...story, montageGraphicText: 'أ'.repeat(4000) })).toBeNull();
  for (const invalid of [null, 7, ['سطر'], 'أ'.repeat(4001), 'سطر\u0000']) {
    expect(storyError({ ...story, montageGraphicText: invalid })).toBeTruthy();
  }
  expect(storyContentChanged(story, { ...story, montageGraphicText: '' })).toBe(false);
  expect(storyContentChanged(story, { ...story, montageGraphicText: copy })).toBe(true);
});

it('keeps montage copy through legacy edits, rejects stale review and restores the selected version', () => {
  const saved = { ...story, montageGraphicText: copy };
  const newer = { ...saved, montageGraphicText: 'النص الجديد' };
  expect(reconcileBulletinStory(saved, newer, { ...story, rank: 123 })?.data).toMatchObject({ rank: 123, montageGraphicText: 'النص الجديد' });
  expect(reconcileBulletinStory(saved, newer, { ...saved, status: 'APPROVED' })).toBeNull();
  expect(reconcileBulletinStory(saved, newer, { ...saved, montageGraphicText: '' })).toBeNull();
  expect(restoreBulletinStoryDraft(newer, saved)).toMatchObject({ status: 'DRAFT', montageGraphicText: copy });
  expect(restoreBulletinStoryDraft(newer, story).montageGraphicText).toBe('');
});

it('keeps montage copy out of playback and restarts approval even when the approving editor clears it', async () => {
  const server = await createTestServer();
  try {
    const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
    const editor = await loginAgent(server.app, 'admin@akhbar.tv');
    const viewer = await loginAgent(server.app, 'presenter@akhbar.tv');
    const current = () => server.db.getRow('bulletinStories', story.id)!;
    const save = async (actor: typeof editor, d: BulletinStory, baseV?: number) => {
      const response = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c: 'bulletinStories', id: story.id, op: 'upsert', baseV, d }],
      }).expect(200);
      return response.body.results[0];
    };
    expect(await save(writer, { ...story, montageGraphicText: copy })).toMatchObject({ ok: true });
    expect(await save(editor, { ...current().d, status: 'APPROVED' }, current().v)).toMatchObject({ ok: true });
    const approved = current();
    expect(approved.d).toMatchObject({ status: 'APPROVED', montageGraphicText: copy });
    const show = bulletinAsShow(server.db.getRow('bulletins', story.bulletinId)!.d, [approved.d]);
    expect(show.rundown[0]).toMatchObject({ scriptText: 'نص المذيع', notes: 'تعليمات الإخراج', graphics: story.graphics });
    expect(show.rundown[0]).not.toHaveProperty('montageGraphicText');
    expect(await save(viewer, { ...approved.d, montageGraphicText: 'تعديل' }, approved.v)).toMatchObject({ ok: false });
    const legacy = { ...approved.d, rank: 100 };
    delete legacy.montageGraphicText;
    expect(await save(writer, legacy, approved.v)).toMatchObject({ ok: true });
    expect(current().d).toMatchObject({ montageGraphicText: copy, status: 'APPROVED' });
    const previous = current();
    expect(await save(editor, { ...previous.d, montageGraphicText: '' }, previous.v)).toMatchObject({ ok: true });
    expect(current().d).toMatchObject({ montageGraphicText: '', script: story.script, status: 'READY', approvals: [] });
    expect(current().d.approvedById).toBeUndefined();
    expect(server.db.getHistoryVersion('bulletinStories', story.id, previous.v)).toMatchObject({ montageGraphicText: copy });
  } finally {
    server.close();
  }
});
