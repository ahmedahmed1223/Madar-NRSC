import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { wireIdFor, ingestFeed, parseFeed, parseMonitoredPage, pollWires, toPlainText } from '../../src/server/wires';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>وكالة الاختبار</title>
<item><title>قمة &amp; اتفاق</title><link>https://example.org/a</link><guid>a-1</guid>
<description><![CDATA[<p>نص <b>الخبر</b></p><script>alert(1)</script><img src=x onerror=alert(2)>]]></description>
<pubDate>${new Date().toUTCString()}</pubDate><category>سياسة</category></item>
<item><title>رابط خطر</title><link>javascript:alert(1)</link><guid>a-2</guid></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Agency</title>
<entry><id>urn:1</id><title type="html">Markets &lt;b&gt;rally&lt;/b&gt;</title>
<link rel="alternate" href="https://example.org/m"/><updated>${new Date().toISOString()}</updated><summary>Stocks up</summary></entry></feed>`;

let server: Awaited<ReturnType<typeof createTestServer>>;
let feedServer: http.Server;
let feedUrl = '';
const H = { 'X-NRCS-Client': 'web' };

beforeAll(async () => {
  server = await createTestServer();
  feedServer = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/rss' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' });
    res.end(RSS);
  });
  await new Promise<void>((r) => feedServer.listen(0, '127.0.0.1', r));
  feedUrl = `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}/redirect`;
});
afterAll(() => {
  feedServer.close();
  server.close();
});

describe('feed parsing', () => {
  it('reads RSS as plain text and drops unsafe links', () => {
    const feed = parseFeed(RSS);
    expect(feed.title).toBe('وكالة الاختبار');
    expect(feed.items[0].title).toBe('قمة & اتفاق');
    expect(feed.items[0].summary).toBe('نص الخبر');
    expect(feed.items[0].categories).toEqual(['سياسة']);
    expect(feed.items[1].link).toBeUndefined();
  });

  it('reads Atom feeds', () => {
    const feed = parseFeed(ATOM);
    expect(feed.items[0]).toMatchObject({ guid: 'urn:1', title: 'Markets rally', link: 'https://example.org/m', summary: 'Stocks up' });
  });

  it('prefers readable encoded RSS content and falls back when the body contains no text', () => {
    const feed = parseFeed(`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
      <item><title>العنوان</title><description>الوصف</description>
        <content:encoded><![CDATA[<p>تفاصيل <em>الخبر</em></p><script>ignored()</script><p>الفقرة الثانية &amp; المزيد</p>]]></content:encoded></item>
      <item><title>صورة</title><content:encoded>&lt;script&gt;ignored()&lt;/script&gt;&lt;img src="x"/&gt;</content:encoded><description>وصف بديل</description></item>
      <item><title>عنوان فقط</title></item>
      <item><title>مادة مطوّلة</title><content:encoded>${'ن'.repeat(4200)}</content:encoded></item>
    </channel></rss>`);
    expect(feed.items[0]).toMatchObject({ summary: 'تفاصيل الخبر\nالفقرة الثانية & المزيد', feedTextKind: 'content' });
    expect(feed.items[1]).toMatchObject({ summary: 'وصف بديل', feedTextKind: 'summary' });
    expect(feed.items[2].summary).toBe('');
    expect(feed.items[3].summary).toBe('ن'.repeat(3999) + '…');
    expect(feed.items[3].feedTextTruncated).toBe(true);
  });

  it('keeps mixed Atom XHTML in order and never reads a remote or binary content element', () => {
    const feed = parseFeed(`<feed><entry><title>عنوان</title><summary>مختصر</summary><content type="xhtml">
      <div xmlns="http://www.w3.org/1999/xhtml"><p>الأولى <b>والثانية</b> والثالثة</p><p>التتمة</p></div></content></entry>
      <entry><title>مصدر خارجي</title><content src="https://example.invalid/article"/><summary>المتاح</summary></entry>
      <entry><title>صورة</title><content type="image/jpeg">AAA</content><summary>بديل</summary></entry>
      <entry><title>نص</title><content type="html">&lt;p&gt;نص أول&lt;/p&gt;&lt;p&gt;نص ثان&lt;/p&gt;</content><summary>قديم</summary></entry>
    </feed>`);
    expect(feed.items.map(item => item.summary)).toEqual(['الأولى والثانية والثالثة\nالتتمة', 'المتاح', 'بديل', 'نص أول\nنص ثان']);
  });

  it('rejects documents that are not feeds', () => {
    expect(() => parseFeed('<html><body>hi</body></html>')).toThrow();
    expect(toPlainText('<a href="x">a</a> &lt;script&gt;', 50)).toBe('a');
  });
});

describe('wire ingestion', () => {
  it('notifies each responsible editor once on repeated correction without changing copy', () => {
    const source = { id: 'fix-rss', name: 'اختبار التصحيح' };
    const refresh = (title: string) => ingestFeed(server.db, source, parseFeed(
      '<rss><channel><item><guid>fix</guid><title>' + title + '</title></item></channel></rss>'),
    { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false });
    refresh('قبل');
    const wireId = wireIdFor(source.id, 'fix');
    for (const authorId of ['usr-1', 'usr-2']) {
      const id = 'wire-story-' + authorId;
      server.db.writeRow('news', id, { id, authorId, title: 'محفوظ', wireId, status: 'DRAFT' }, 1, null);
    }
    refresh('بعد'); refresh('بعد');
    expect(server.db.listCollection('notifications').filter(row => row.d.linkUrl === '/wires/' + wireId)
      .map(row => row.d.userId).sort()).toEqual(['usr-1', 'usr-2']);
    expect(server.db.getRow('news', 'wire-story-usr-1')?.d.title).toBe('محفوظ');
  });
  it('stores each item once', () => {
    const cfg = { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false };
    const feed = parseFeed(RSS);
    const src = { id: 'src-t', name: 'اختبار' };
    expect(ingestFeed(server.db, src, feed, cfg)).toBe(2);
    expect(ingestFeed(server.db, src, feed, cfg)).toBe(0);
  });

  it('fills a title-only wire on refresh once, without another intake or replacing an existing body', () => {
    const source = { id: 'late-rss', name: 'وكالة الاختبار' };
    const cfg = { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false };
    const refresh = (text: string) => ingestFeed(server.db, source, parseFeed(
      '<rss><channel><title>اختبار</title><item><guid>repeat</guid><title>خدمات المدينة</title>' +
      '<description>' + text + '</description></item></channel></rss>'), cfg);
    const row = () => server.db.getRow('wires', wireIdFor(source.id, 'repeat'))!;
    expect(refresh('')).toBe(1);
    const initial = row();
    expect(refresh('بدأ العمل اليوم في المدينة.')).toBe(0);
    const updated = row();
    expect(updated.d).toMatchObject({ summary: 'بدأ العمل اليوم في المدينة.', feedTextKind: 'summary', fetchedAt: initial.d.fetchedAt });
    expect(updated.p).toBe(initial.p);
    expect(refresh('محتوى آخر')).toBe(0);
    expect(row()).toEqual(updated);
  });

  it('skips items older than the retention window', () => {
    const old = RSS.replace(/<pubDate>.*?<\/pubDate>/, '<pubDate>Mon, 01 Jan 2001 00:00:00 GMT</pubDate>').replace(/a-1/, 'old-1');
    const n = ingestFeed(server.db, { id: 'src-old', name: 'x' }, parseFeed(old), { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false });
    expect(n).toBe(1); // only the undated item (treated as fetched now)
  });

  it('polls enabled sources end to end (following redirects)', async () => {
    const src = server.db.listCollection('sources')[0];
    server.db.writeRow('sources', src.id, { ...src.d, feedUrl, feedEnabled: true }, src.p, null);
    const [status] = await pollWires(server.db, { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: true });
    expect(status.ok).toBe(true);
    expect(status.added).toBe(2);
    const wires = server.db.listCollection('wires').filter((w) => w.d.sourceId === src.id);
    expect(wires.map((w) => w.d.title)).toContain('قمة & اتفاق');
  });

  it('returns separate title and plain-text samples in the authorized feed test without persisting an item', async () => {
    const fixture = await createTestServer({ WIRE_ALLOW_PRIVATE_HOSTS: 'true' });
    try {
      const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
      const before = fixture.db.listCollection('wires');
      const result = await admin.post('/api/v1/wires/test').set(H).send({ url: feedUrl });
      expect(result.status).toBe(200);
      expect(result.body.data).toMatchObject({ sample: ['قمة & اتفاق', 'رابط خطر'], sampleText: ['نص الخبر', ''] });
      expect(fixture.db.listCollection('wires')).toEqual(before);
    } finally { fixture.close(); }
  });

  it('blocks internal addresses unless explicitly allowed', async () => {
    const [status] = await pollWires(server.db, { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false });
    expect(status.ok).toBe(false);
    expect(status.message).toContain('عنوان داخلي');

    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const res = await admin.post('/api/v1/wires/test').set(H).send({ url: 'http://169.254.169.254/latest/meta-data' });
    expect(res.status).toBe(422);
  });

  it('wires are read-only for clients', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const res = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'wires', op: 'upsert', id: 'wire-x', d: { id: 'wire-x', title: 'fake' } }] });
    expect(res.body.results[0].code).toBe('FORBIDDEN');
    const data = await editor.get('/api/v1/data');
    expect(data.body.collections.wires.length).toBeGreaterThan(0);
  });
});


it('detects content changes without treating clocks or scripts as updates', () => {
  const url = 'https://example.org/news';
  const first = parseMonitoredPage('<title>الأخبار</title><main><p>تغطية جديدة</p><time>11:01</time><script>ping()</script></main>', url);
  const same = parseMonitoredPage('<title>الأخبار</title><main><p>تغطية جديدة</p><time>11:02</time><script>other()</script></main>', url);
  const changed = parseMonitoredPage('<title>الأخبار</title><main><p>تغطية محدّثة</p></main>', url);
  expect(first).toEqual(same);
  expect(changed.items[0].guid).not.toBe(first.items[0].guid);
});

it('routes matched source updates to the selected recipient once', () => {
  const user = server.db.getCredentialsByEmail('editor@akhbar.tv')!;
  const source = { id: 'watch-rule-test', name: 'رصد تجريبي', monitorRule: { recipient: 'user' as const, id: user.userId, keywords: ['تغطية'] } };
  const feed = { title: source.name, items: [{ guid: 'first', title: 'تغطية جديدة', summary: '', categories: [] }] };
  const config = { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false };
  expect(ingestFeed(server.db, source, feed, config)).toBe(1);
  expect(ingestFeed(server.db, source, feed, config)).toBe(0);
  const notices = server.db.listCollection('notifications').filter(row => row.d.title === 'متابعة رصد تجريبي');
  expect(notices.map(row => row.d.userId)).toEqual([user.userId]);
});
