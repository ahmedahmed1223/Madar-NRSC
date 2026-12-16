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
});
