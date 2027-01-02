import { expect, it } from 'vitest';
import { RELEASES, type Release } from '../../src/content/whatsNew';
import { HELP_ARTICLES } from '../../src/content/help';
import { GRAPHICS_ROUTES } from '../../src/shared/navigation';
import { isKnownScreen, parsePath, routeToPath } from '../../src/services/router';
import { filteredReleases, releaseNotesDocument } from '../../src/services/documents/releaseNotes';
import { renderHtml } from '../../src/services/documents/renderHtml';

it('uses routable screen IDs and real, round-tripping destinations throughout the release history', () => {
  const invalid: string[] = [];
  for (const release of filteredReleases(RELEASES, '', 'all')) {
    for (const item of release.items) {
      if (item.screen === undefined) continue;
      const nav = item.screen;
      const focusId = item.focusId ?? null;
      const path = routeToPath({ nav, focusId });
      const route = parsePath(path);
      const knownFocus = !focusId ||
        (nav === 'help' && HELP_ARTICLES.some(article => article.id === focusId)) ||
        (nav === 'media' && GRAPHICS_ROUTES.some(target => '/' + target === path)) ||
        nav === 'settings' || nav === 'reports';
      if (!isKnownScreen(nav) || route.view !== nav || route.id !== focusId || !knownFocus) {
        invalid.push((item.id || release.version) + ' → ' + path);
      }
    }
  }
  expect(invalid).toEqual([]);
});

const releases: Release[] = [
  { version: '2.0', title: 'إصدار تجريبي', date: '2026-10-25', sections: [
    { title: 'النشرات', items: [{ kind: 'new', text: 'إضافة القصة' }, { kind: 'fixed', text: 'استعادة النص <المحفوظ>' }] },
    { title: 'الأرشيف', items: [{ kind: 'fixed', text: 'مراجعة الصورة' }] },
  ] },
  { version: '1.0', title: 'البداية', date: '2026-08-01', items: [{ kind: 'improved', text: 'ترتيب الصفوف' }] },
];

it('matches version components in either numeral system without matching unrelated digits', () => {
  const history = ['5.10.0', '5.0.11', '5.0.1'].map(version => ({ ...releases[0], version }));
  for (const query of ['5.0.1', 'v5.0.1', '٥٫٠٫١']) {
    const result = filteredReleases(history, query, 'fixed');
    expect(result.map(row => row.version)).toEqual(['5.0.1']);
    expect(result[0].items).toHaveLength(2);
  }
  expect(filteredReleases(history, '٥.٠', 'all').map(row => row.version)).toEqual(['5.0.11', '5.0.1']);
});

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
