import { expect, it } from 'vitest';
import type { Release } from '../../src/content/whatsNew';
import { filteredReleases, releaseNotesDocument } from '../../src/services/documents/releaseNotes';
import { renderHtml } from '../../src/services/documents/renderHtml';

const releases: Release[] = [
  { version: '2.0', title: 'إصدار تجريبي', date: '2026-10-25', sections: [
    { title: 'النشرات', items: [{ kind: 'new', text: 'إضافة القصة' }, { kind: 'fixed', text: 'استعادة النص <المحفوظ>' }] },
    { title: 'الأرشيف', items: [{ kind: 'fixed', text: 'مراجعة الصورة' }] },
  ] },
  { version: '1.0', title: 'البداية', date: '2026-08-01', items: [{ kind: 'improved', text: 'ترتيب الصفوف' }] },
];

it('keeps the matching section and change type only, and escapes release text for printing', () => {
  const filtered = filteredReleases(releases, 'النشرات', 'fixed');
  expect(filtered).toHaveLength(1);
  expect(filtered[0].items).toHaveLength(1);
  const html = renderHtml(releaseNotesDocument(filtered, 'النشرات', 'fixed'));
  expect(html).toContain('إصلاح — استعادة النص &lt;المحفوظ&gt;');
  expect(html).toContain('النشرات');
  expect(html).not.toMatch(/إضافة القصة|الأرشيف|ترتيب الصفوف/);
});

it('includes flat and grouped releases once and preserves their display order', () => {
  const filtered = filteredReleases(releases, '', 'all');
  const html = renderHtml(releaseNotesDocument(filtered, '', 'all'));
  expect(html.match(/<li>/g)).toHaveLength(4);
  expect(html.indexOf('إصدار تجريبي')).toBeLessThan(html.indexOf('البداية'));
  expect(filteredReleases(releases, 'بحث غير موجود', 'all')).toEqual([]);
});
