import { expect, it } from 'vitest';
import { extractWireArticle, wireArticleUrl } from '../../src/server/wireArticle';

it('accepts only the configured publisher and allows the www alias', () => {
  expect(wireArticleUrl('https://www.example.com/rss', 'https://example.com/news/story')).toContain('/news/story');
  for (const url of ['https://news.other.test/story', 'http://example.com/story', 'https://example.com:8443/story', 'https://a@example.com/story', 'https://127.0.0.1/story']) {
    expect(wireArticleUrl('https://www.example.com/rss', url)).toBeUndefined();
  }
});

it('extracts the article paragraphs and drops navigation, scripts and surrounding material', () => {
  const paragraph = 'أعلنت البلدية تفاصيل أعمال الصيانة الجديدة في الحي وأوضحت أنها ستنشر الجدول الزمني على موقعها الرسمي خلال الأيام المقبلة.';
  const article = '<main><nav>الأقسام</nav><article><p>' + paragraph + '</p><p>وصرحت بأن النقل العام سيظل متاحًا.</p><aside><p>اقرأ أيضًا</p></aside><script>alert(1)</script></article><footer>حقوق النشر</footer></main>';
  expect(extractWireArticle(article)?.text).toBe(paragraph + '\n\nوصرحت بأن النقل العام سيظل متاحًا.');
  expect(extractWireArticle('<main><p>مجرد صفحة فهرس</p></main>')).toBeUndefined();
});

it('denies unauthenticated requests, and uses only the stored same-publisher URL', async () => {
  const { createTestServer, loginAgent } = await import('../helpers');
  const server = await createTestServer();
  try {
    const sourceId = 'article-registered-feed';
    const wireId = 'wire-off-domain-story';
    server.db.writeRow('sources', sourceId, { id: sourceId, name: 'وكالة اختبار', feedEnabled: true,
      feedUrl: 'https://example.com/rss', monitorTransport: 'feed' }, 0, null);
    server.db.writeRow('wires', wireId, { id: wireId, sourceId, sourceName: 'وكالة اختبار', title: 'خبر', summary: 'مقتطف',
      link: 'https://other.example.test/story', publishedAt: new Date().toISOString() }, 0, null);
    const path = '/api/v1/wires/' + wireId + '/article-text';
    const header = { 'X-NRCS-Client': 'web' };
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const { body } = await editor.post(path).set(header).send({ url: 'https://example.com/override' }).expect(422);
    expect(body.error).toContain('نطاق الناشر');
    await editor.post('/api/v1/wires/unknown-wire/article-text').set(header).send({}).expect(404);
  } finally { server.close(); }
});

it('uses explicitly public structured article text and rejects a declared paywall', () => {
  const articleBody = 'أعلنت البلدية تفاصيل أعمال الصيانة الجديدة في الحي وأوضحت أنها ستنشر الجدول الزمني على موقعها الرسمي خلال الأيام المقبلة. ودعت الأهالي إلى مراجعة الخطط المعلنة.';
  const html = (free: boolean) => '<script type="application/ld+json">' +
    JSON.stringify({ '@type': 'NewsArticle', isAccessibleForFree: free, articleBody }) + '</script>';
  expect(extractWireArticle(html(true))?.text).toBe(articleBody);
  expect(extractWireArticle(html(false) + '<article><p>' + articleBody + '</p></article>')).toBeUndefined();
});
