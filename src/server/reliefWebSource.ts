import sanitizeHtml from 'sanitize-html';
import type { ParsedFeed } from './wires';

const REPORTS_ENDPOINT = 'https://api.reliefweb.int/v2/reports';
const LIMIT = 20;
const MAX_RESPONSE_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 8_000;
const TITLE = 'ReliefWeb — تقارير فلسطين';
const query = {
  limit: LIMIT,
  profile: 'list',
  slim: 1,
  fields: { include: ['headline.summary', 'country.iso3'] },
  sort: ['date.created:desc'],
  filter: { operator: 'AND', conditions: [
    { field: 'country.iso3', value: 'PSE' },
    { field: 'status', value: 'published' },
  ] },
};

type Obj = Record<string, unknown>;
const record = (value: unknown): Obj | undefined => value != null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, max: number) => {
  if (typeof value !== 'string') return '';
  return sanitizeHtml(value, {
    allowedTags: [], allowedAttributes: {},
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'template', 'iframe', 'svg'],
  }).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
};

function sourceLink(value: unknown, id: string): string | undefined {
  if (typeof value !== 'string' || value.length > 2_000) return;
  try {
    const link = new URL(value);
    if (link.origin !== 'https://reliefweb.int' || link.username || link.password || !(link.pathname.startsWith('/report/') || link.pathname === '/node/' + id)) return;
    link.hash = '';
    return link.toString();
  } catch { return undefined; }
}

function reportDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

async function readBoundedResponse(response: Response): Promise<unknown> {
  const tooLarge = () => new Error('استجابة ReliefWeb تتجاوز الحجم المسموح.');
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw new Error('استجابة ReliefWeb غير صالحة.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let size = 0;
  try {
    while (true) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try { step = await reader.read(); }
      catch { throw new Error('تعذّر الاتصال بـ ReliefWeb. حاول مجددًا لاحقًا.'); }
      if (step.done) break;
      size += step.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      result += decoder.decode(step.value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(result + decoder.decode()); }
  catch { throw new Error('استجابة ReliefWeb غير صالحة.'); }
}

function toFeed(value: unknown): ParsedFeed {
  const rows = record(value)?.data;
  if (!Array.isArray(rows)) throw new Error('استجابة ReliefWeb غير صالحة.');
  const items: ParsedFeed['items'] = [];
  const seen = new Set<string>();
  for (const raw of rows.slice(0, LIMIT)) {
    const row = record(raw);
    const fields = record(row?.fields);
    const id = typeof row?.id === 'number' || typeof row?.id === 'string' ? String(row.id) : '';
    if (!fields || fields.status !== 'published' || !list(fields.country).some(country => record(country)?.iso3 === 'PSE') ||
        !/^\d{1,20}$/.test(id) || seen.has(id)) continue;
    const link = sourceLink(fields.url, id);
    const title = text(fields.title, 300);
    if (!link || !title) continue;
    const date = record(fields.date);
    const publishedAt = reportDate(date?.created) ?? reportDate(date?.original);
    if (!publishedAt) continue;
    // Keep the publisher's short summary and original citation, not its full report or attachments.
    const summary = text(record(fields.headline)?.summary, 4_001);
    const truncated = summary.length > 4_000;
    const categories = ['ReliefWeb', ...list(fields.source).slice(0, 5).map(source => text(record(source)?.name, 60)).filter(Boolean)];
    items.push({ guid: 'reliefweb:' + id, title, link, summary: truncated ? summary.slice(0, 3_999).replace(/[\uD800-\uDBFF]$/, '') + '…' : summary,
      ...(summary && { feedTextKind: 'summary' }), ...(truncated && { feedTextTruncated: true }),
      categories: [...new Set(categories)], publishedAt });
    seen.add(id);
  }
  return { title: TITLE, items };
}

/** The POST is ReliefWeb's read-only search API; requests never use a configured source URL. */
export async function readReliefWebReports({ appName = process.env.MADAR_RELIEFWEB_APPNAME, request = fetch }:
  { appName?: string; request?: typeof fetch } = {}): Promise<ParsedFeed> {
  const name = appName?.trim();
  if (!name || !/^[a-z0-9][a-z0-9._-]{1,127}$/i.test(name) || /^replace-with-app-name$/i.test(name)) {
    throw new Error('يلزم إعداد اسم تطبيق ReliefWeb المعتمد (appname) قبل تفعيل الجلب.');
  }
  const url = new URL(REPORTS_ENDPOINT);
  url.searchParams.set('appname', name);
  let response: Response;
  try {
    response = await request(url, { method: 'POST', redirect: 'error', credentials: 'omit',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(query) });
  } catch { throw new Error('تعذّر الاتصال بـ ReliefWeb. حاول مجددًا لاحقًا.'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) throw new Error('رفض ReliefWeb اسم التطبيق. تحقّق من اعتماد appname.');
    if (response.status === 429) throw new Error('بلغت طلبات ReliefWeb الحد المسموح. حاول مجددًا لاحقًا.');
    throw new Error('تعذّر جلب تقارير ReliefWeb.');
  }
  return toFeed(await readBoundedResponse(response));
}
