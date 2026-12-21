import { describe, expect, it } from 'vitest';
import { digitalCopyOf } from '../../src/shared/digitalPublishing';
import { draftDifferences, selectedDraftFields } from '../../src/shared/newsDraftRecovery';

describe('selective news recovery', () => {
  it('restores an individual channel without reverting other channels, embargo, or story metadata', () => {
    const current = {
      digitalDraft: digitalCopyOf({ x: 'من الخادم', telegram: 'نص معتمد' }),
      embargoUntil: '2028-01-02T10:15', embargoNote: 'بانتظار النشر',
      keywords: ['عاجل'], isBreaking: true, content: '<p>نص</p>',
    };
    const draft = {
      digitalDraft: { x: 'تحديث', telegram: 'قديم' }, embargoUntil: '', embargoNote: '',
      keywords: [], isBreaking: false, content: '<p><strong>نص</strong></p>', status: 'APPROVED',
    };
    const fields = draftDifferences(current, draft, false);
    expect(fields.map(f => f.key).sort()).toEqual([
      'content', 'digitalDraft.telegram', 'digitalDraft.x', 'embargoNote', 'embargoUntil', 'isBreaking', 'keywords',
    ]);
    expect(selectedDraftFields(current, fields, ['digitalDraft.x', 'status'])).toEqual({
      digitalDraft: { ...current.digitalDraft, x: 'تحديث' },
    });
    expect(selectedDraftFields(current, fields, ['keywords', 'isBreaking'])).toEqual({ keywords: [], isBreaking: false });
    expect(selectedDraftFields(current, fields, [])).toEqual({});
  });

  it('ignores invalid fields, absent legacy fields and quick-form controls on saved stories', () => {
    const current = { fieldLine: '', fieldBreaking: false, title: 'عنوان', sourceId: 'أ', videos: [] };
    const draft = { fieldLine: 'عاجل', fieldBreaking: true, title: {}, videoUrl: '/test.mp4' };
    const fields = draftDifferences(current, draft, false);
    expect(fields.map(f => f.key)).toEqual(['videos']);
    expect(selectedDraftFields(current, fields, ['videos'])).toMatchObject({ videos: [{ url: '/test.mp4' }] });
    expect(draftDifferences(current, draft, true).map(f => f.key)).toContain('fieldLine');
  });

  it('restores approved graphics and their revision as one selected field', () => {
    const reference = { candidateId: '134679ab-de12-4334-9777-123456789abc', revision: 2 };
    const current = { grafDraft: null, title: 'عنوان' };
    const next = { mode: 'static', reference, values: [{ key: 'guest', text: 'ليلى أمين' }] };
    const fields = draftDifferences(current, { grafDraft: next, title: 'مسودة' }, false);
    expect(selectedDraftFields(current, fields, ['grafDraft'])).toEqual({ grafDraft: next });
    expect(draftDifferences(current, { grafDraft: { ...next, reference: { ...reference, revision: -1 } } }, false)).toEqual([]);
    expect(selectedDraftFields({ grafDraft: next }, draftDifferences({ grafDraft: next }, { grafDraft: null }, false), ['grafDraft']))
      .toEqual({ grafDraft: null });
  });

  it('restores only valid instance lists, distinguishing removal from an older draft', () => {
    const reference = { candidateId: '134679ab-de12-4334-9777-123456789abc', revision: 2 };
    const item = { id: '134679ab-de12-4334-9777-123456789abd', reference, layer: 1, hidden: false,
      values: [{ key: 'guest', text: 'ليلى أمين' }] };
    const current = { ografInstances: [item], title: 'عنوان' };
    const next = [{ ...item, hidden: true, durationMs: 5000 }];
    const fields = draftDifferences(current, { ografInstances: next, title: 'خبر آخر' }, false);
    expect(selectedDraftFields(current, fields, ['ografInstances'])).toEqual({ ografInstances: next });
    expect(draftDifferences(current, { ografInstances: [] }, false)).toMatchObject([{ key: 'ografInstances', value: [] }]);
    for (const value of [undefined, null, [item, item], [{ ...item, layer: 200 }], [{ ...item, source: 'x' }]]) {
      expect(draftDifferences(current, { ografInstances: value }, false)).toEqual([]);
    }
  });
});
