import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readXSource, xSourceConfigured } from '../../src/server/xSource';

const profile = 'https://x.com/News_desk';
const user = { data: { id: '12345', username: 'news_desk' } };
const token = 'synthetic-server-token';
const outbound = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', outbound.mockReset());
  vi.stubEnv('MADAR_X_BEARER_TOKEN', token);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps X disabled without a configured server credential', async () => {
  expect(xSourceConfigured()).toBe(true);
  vi.stubEnv('MADAR_X_BEARER_TOKEN', '   ');
  expect(xSourceConfigured()).toBe(false);
  await expect(readXSource(profile)).rejects.toThrow(/إعداد/);
  expect(outbound).not.toHaveBeenCalled();
});

it('only accepts public X profiles and never sends requests to a supplied host', async () => {
  for (const url of ['http://x.com/desk', 'https://x.com.evil.test/desk', 'https://user@x.com/desk',
    'https://x.com:8080/desk', 'https://x.com/search', 'https://x.com/desk/status/123', 'https://x.com/too_long_for_a_handle']) {
    await expect(readXSource(url)).rejects.toThrow(/رابط/);
  }
  expect(outbound).not.toHaveBeenCalled();
});

it('uses the fixed X endpoints once, limits results and preserves canonical post IDs and publication times', async () => {
  const posts = Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 101), text: 'عاجل\nالنص الكامل', created_at: '2026-12-08T08:00:00Z',
  }));
  outbound.mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json({ data: posts }));
  const feed = await readXSource(profile);
  expect(outbound).toHaveBeenCalledTimes(2);
  const [lookup, timeline] = outbound.mock.calls;
  expect(lookup[0]).toBe('https://api.x.com/2/users/by/username/News_desk');
  const target = new URL(String(timeline[0]));
  expect(target.origin + target.pathname).toBe('https://api.x.com/2/users/12345/tweets');
  expect(target.searchParams.get('max_results')).toBe('10');
  expect(target.searchParams.get('tweet.fields')).toContain('created_at');
  for (const [, init] of outbound.mock.calls) {
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
    expect(new Headers(init?.headers).get('Authorization') === 'Bearer ' + token).toBe(true);
  }
  expect(feed.items).toHaveLength(10);
  expect(feed.items[0]).toMatchObject({
    guid: '101', title: 'عاجل', summary: posts[0].text, feedTextKind: 'content',
    link: profile + '/status/101', publishedAt: '2026-12-08T08:00:00.000Z',
  });
  expect(JSON.stringify(feed).includes(token)).toBe(false);
});

it('keeps long-form posts bounded and ignores malformed, duplicate and empty records', async () => {
  outbound.mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json({ data: [
    { id: '123', text: 'مختصر', note_tweet: { text: 'أ'.repeat(3998) + '👋نص' } },
    { id: '123', text: 'تكرار' }, { id: '../../invalid', text: 'غير صالح' }, { id: '124', text: ' ' }, null,
  ] }));
  const { items } = await readXSource(profile);
  expect(items).toHaveLength(1);
  expect(items[0].title.length).toBeLessThanOrEqual(300);
  expect(items[0].summary).toBe('أ'.repeat(3998) + '…');
  expect(items[0].feedTextTruncated).toBe(true);
});

it('distinguishes a timeline with no posts from an unavailable timeline', async () => {
  outbound.mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json({ meta: { result_count: 0 } }));
  expect((await readXSource(profile)).items).toEqual([]);
  outbound.mockResolvedValueOnce(Response.json(user)).mockResolvedValueOnce(Response.json({ errors: [{ detail: token }] }));
  await expect(readXSource(profile)).rejects.toThrow(/المنشورات/);
});

it('does not follow an invalid user identity with a timeline request', async () => {
  outbound.mockResolvedValueOnce(Response.json({ data: { id: '../other' } }));
  await expect(readXSource(profile)).rejects.toThrow(/الحساب/);
  outbound.mockResolvedValueOnce(Response.json({ data: { id: '123', username: 'other' } }));
  await expect(readXSource(profile)).rejects.toThrow(/الحساب/);
  expect(outbound).toHaveBeenCalledTimes(2);
});

it('keeps HTTP errors, unreadable responses and network failures free of upstream details', async () => {
  for (const status of [302, 401, 402, 403, 404, 429, 503]) {
    outbound.mockResolvedValueOnce(new Response(token, { status }));
    const message = await readXSource(profile).then(() => '', error => String(error.message));
    expect(message.includes(token)).toBe(false);
    expect(message).toContain(String(status));
  }
  outbound.mockRejectedValueOnce(new Error(token)).mockResolvedValueOnce(new Response(token));
  for (let i = 0; i < 2; i++) {
    const message = await readXSource(profile).then(() => '', error => String(error.message));
    expect(message.includes(token)).toBe(false);
    expect(message).toContain('X');
  }
  expect(outbound).toHaveBeenCalledTimes(9);
});
