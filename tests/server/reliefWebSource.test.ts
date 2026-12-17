import { expect, it, vi } from 'vitest';
import { readReliefWebReports } from '../../src/server/reliefWebSource';

it('asks only for recent published Palestine reports and prepares safe source items', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: [
    { id: '123', fields: {
      title: '<b>تحديث إنساني</b>', url: 'https://reliefweb.int/report/occupied-palestinian-territory/update',
      country: [{ iso3: 'PSE' }], status: 'published',
      date: { created: '2026-12-16T11:00:00Z', original: '2026-12-15T12:00:00Z' },
      headline: { summary: 'نص <script>ignored()</script>البيان' }, source: [{ name: 'OCHA' }],
    } },
    { id: 125, fields: { title: 'غير منشور', status: 'to-review', country: [{ iso3: 'PSE' }] } },
    { id: 126, fields: { title: 'بلد آخر', status: 'published', country: [{ iso3: 'SYR' }] } },
    { id: 127, fields: { title: 'رابط غير صالح', status: 'published', country: [{ iso3: 'PSE' }], url: 'https://elsewhere.test/report/a' } },
    { id: 128, fields: { title: 'عنوان فقط', status: 'published', country: [{ iso3: 'PSE' }],
      url: 'https://reliefweb.int/node/128', date: { created: '2026-12-15T11:00:00Z' } } },
  ] }), { headers: { 'Content-Type': 'application/json' } }));
  const result = await readReliefWebReports({ appName: 'test-app_123', request });
  const [url, opts] = request.mock.calls[0];
  expect(String(url)).toBe('https://api.reliefweb.int/v2/reports?appname=test-app_123');
  expect(opts).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
  expect(JSON.parse(String(opts?.body))).toMatchObject({
    limit: 20, slim: 1, sort: ['date.created:desc'], filter: { operator: 'AND', conditions: [
      { field: 'country.iso3', value: 'PSE' }, { field: 'status', value: 'published' },
    ] },
  });
  expect(result.items).toEqual([{
    guid: 'reliefweb:123', title: 'تحديث إنساني', summary: 'نص البيان',
    feedTextKind: 'summary', link: 'https://reliefweb.int/report/occupied-palestinian-territory/update',
    categories: ['ReliefWeb', 'OCHA'], publishedAt: '2026-12-16T11:00:00.000Z',
  }, {
    guid: 'reliefweb:128', title: 'عنوان فقط', summary: '', link: 'https://reliefweb.int/node/128',
    categories: ['ReliefWeb'], publishedAt: '2026-12-15T11:00:00.000Z',
  }]);
});

it('does not contact ReliefWeb without a configured appname or with a URL-like value', async () => {
  const request = vi.fn<typeof fetch>();
  for (const appName of ['', 'https://elsewhere.test', 'replace-with-app-name']) {
    await expect(readReliefWebReports({ appName, request })).rejects.toThrow('appname');
  }
  expect(request).not.toHaveBeenCalled();
});

it('declines oversized, invalid, rate-limited or failed responses without leaking appname', async () => {
  const request = vi.fn<typeof fetch>();
  request.mockResolvedValueOnce(new Response('{"data":[]}', { headers: { 'Content-Length': '800000' } }));
  request.mockResolvedValueOnce(new Response(JSON.stringify({ data: [], junk: 'x'.repeat(800000) })));
  request.mockResolvedValueOnce(new Response('{"data":"malformed"}'));
  request.mockResolvedValueOnce(new Response('test-app_123', { status: 429 }));
  request.mockRejectedValueOnce(new Error('secret test-app_123'));
  const options = { request, appName: 'test-app_123' };
  await expect(readReliefWebReports(options)).rejects.toThrow('الحجم');
  await expect(readReliefWebReports(options)).rejects.toThrow('الحجم');
  await expect(readReliefWebReports(options)).rejects.toThrow('غير صالحة');
  await expect(readReliefWebReports(options)).rejects.toThrow('الحد المسموح');
  await expect(readReliefWebReports(options)).rejects.toThrow('تعذّر الاتصال بـ ReliefWeb');
});
