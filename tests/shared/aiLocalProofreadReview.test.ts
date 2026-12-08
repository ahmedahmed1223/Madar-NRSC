import { expect, it } from 'vitest';
import { createLocalProofreadReview } from '../../src/shared/aiLocalProofreadReview';

it('changes only a checked edit, leaves names and numbers, and refuses stale source/authority', () => {
  const html = '<p>وصل أحمد الى المكان في ١٢:٣٠، ثم اكد الخبر.</p><p>«الى البيان»</p>';
  const review = createLocalProofreadReview(html, 'workspace-a:station-a:news:1')!;
  expect(review.issues.map(issue => issue.original)).toEqual(['الى', 'اكد']);
  expect(review.apply([], html, 'workspace-a:station-a:news:1')).toBeNull();
  expect(review.apply([0, 99], html, 'workspace-a:station-a:news:1')).toBeNull();
  expect(review.apply([0], html + ' ', 'workspace-a:station-a:news:1')).toBeNull();
  expect(review.apply([0], html, 'workspace-a:station-b:news:1')).toBeNull();
  expect(review.apply([0], html, null)).toBeNull();
  expect(review.apply([0], html, 'workspace-a:station-a:news:1'))
    .toBe('<p>وصل أحمد إلى المكان في ١٢:٣٠، ثم اكد الخبر.</p><p>«الى البيان»</p>');
  expect(createLocalProofreadReview('<p>' + 'اكد '.repeat(6000) + '</p>', 'scope')).toBeNull();
});

it('protects serialized and curly quotations across rich text without changing original HTML offsets', () => {
  const html = '<p>وصل الى المكان.</p><p>&quot;الى <b>البيان</b>&#34;</p><p>‘الى التقرير’</p><p>&#x2018;الى التقرير&rsquo;</p>';
  const review = createLocalProofreadReview(html, 'scope')!;
  expect(review.issues.map(issue => issue.original)).toEqual(['الى']);
  expect(review.apply([0], html, 'scope')).toBe(html.replace('وصل الى', 'وصل إلى'));
});

it('suppresses suggestions for an ambiguous or incomplete encoded quote', () => {
  for (const html of ['<p>الى هنا &quotالى البيان</p>', '<p>الى هنا &ldquo;الى البيان</p>', '<p>الى هنا &NotAQuote;الى البيان</p>']) {
    expect(createLocalProofreadReview(html, 'scope')).toMatchObject({ issues: [], quoteFormatUnclear: true });
  }
});
