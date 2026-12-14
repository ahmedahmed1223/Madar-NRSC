import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acknowledgeTelegramSources, readTelegramProfile, readTelegramSources, telegramSourceConfigured,
} from '../../src/server/telegramSource';

const token = '123456:test-only';
const source = 'https://t.me/NewsDesk';
const other = 'https://t.me/secondDesk';
const chat = { id: -100123, type: 'channel', username: 'newsdesk', title: 'غرفة الأخبار' };
const post = { chat, message_id: 56, date: 1735689600, text: 'عنوان الخبر\nتفاصيل الخبر' };
const outbound = vi.fn<typeof fetch>();
const success = (result: unknown) => Response.json({ ok: true, result });
const body = (i: number) => JSON.parse(String(outbound.mock.calls[i][1]?.body));

beforeEach(() => {
  vi.stubGlobal('fetch', outbound.mockReset());
  vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', token);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Telegram wire sources', () => {
  it('dispatches one batch to the requested public channels only, retaining original URL keys', async () => {
    outbound.mockResolvedValueOnce(success([
      { update_id: 101, channel_post: post },
      { update_id: 102, channel_post: { ...post, chat: { ...chat, id: -100124, username: 'SecondDesk' }, text: undefined, caption: 'وصف الصورة' } },
      { update_id: 103, channel_post: { ...post, chat: { ...chat, username: 'unlisted' } } },
      { update_id: 104, channel_post: { ...post, chat: { ...chat, type: 'supergroup' } } },
      { update_id: 105, channel_post: { ...post, chat: { ...chat, username: undefined } } },
      { update_id: 106, message: post },
    ]));
    const empty = 'https://t.me/EmptyDesk';
    const feeds = await readTelegramSources([source, other, empty]);
    expect(outbound).toHaveBeenCalledExactlyOnceWith(`https://api.telegram.org/bot${token}/getUpdates`, expect.objectContaining({
      method: 'POST', redirect: 'error',
    }));
    expect(body(0).allowed_updates).toContain('channel_post');
    expect(feeds.size).toBe(3);
    expect(feeds.get(empty)?.items).toEqual([]);
    expect(feeds.get(source)).toMatchObject({
      title: chat.title, items: [{
        title: 'عنوان الخبر', summary: post.text, feedTextKind: 'content',
        link: 'https://t.me/newsdesk/56', publishedAt: '2025-01-01T00:00:00.000Z',
      }],
    });
    expect(feeds.get(other)?.items).toMatchObject([{ title: 'وصف الصورة' }]);
    expect(feeds.get(source)?.items[0].guid).not.toEqual(feeds.get(other)?.items[0].guid);
  });

  it('replays failed writes with stable wire IDs and advances only after the entire batch was saved', async () => {
    const updates = [{ update_id: 301, channel_post: post }, { update_id: 304, message: post }];
    outbound.mockResolvedValueOnce(success(updates)).mockResolvedValueOnce(success(updates))
      .mockResolvedValueOnce(success([])).mockResolvedValueOnce(success([]));
    const failed = await readTelegramSources([source]);
    const retry = await readTelegramSources([source]);
    expect(body(0)).not.toHaveProperty('offset');
    expect(body(1)).not.toHaveProperty('offset');
    expect(retry.get(source)?.items[0].guid).toBe(failed.get(source)?.items[0].guid);
    acknowledgeTelegramSources(retry);
    vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', '654321:another-bot');
    await readTelegramSources([source]);
    expect(body(2)).not.toHaveProperty('offset');
    vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', token);
    await readTelegramSources([source]);
    expect(body(3).offset).toBe(305);
  });

  it('keeps the latest edit in a batch and caps long wire text without splitting emoji', async () => {
    outbound.mockResolvedValueOnce(success([
      { update_id: 2, channel_post: post },
      { update_id: 3, edited_channel_post: { ...post, text: 'ع'.repeat(3998) + '📺نص' } },
    ]));
    const feed = (await readTelegramSources([source])).get(source);
    expect(feed?.items).toMatchObject([{ summary: 'ع'.repeat(3998) + '…', feedTextTruncated: true }]);
    expect(feed?.items[0].title.length).toBeLessThanOrEqual(300);
  });

  it('checks the bot membership without consuming the queue and rejects non-members', async () => {
    for (const status of ['administrator', 'left']) {
      outbound.mockResolvedValueOnce(success(chat)).mockResolvedValueOnce(success({ id: 123456, is_bot: true }))
        .mockResolvedValueOnce(success({ status }));
    }
    await expect(readTelegramProfile(source)).resolves.toEqual({ title: chat.title, items: [] });
    await expect(readTelegramProfile(source)).rejects.toThrow(/عضو/);
    expect(outbound.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual([
      'getChat', 'getMe', 'getChatMember', 'getChat', 'getMe', 'getChatMember',
    ]);
    expect(body(0).chat_id.toLowerCase()).toBe('@newsdesk');
    expect(body(2)).toEqual({ chat_id: chat.id, user_id: 123456 });
  });

  it('makes no requests for invalid public channel links, an empty list or a missing token', async () => {
    expect(telegramSourceConfigured()).toBe(true);
    await expect(readTelegramProfile('https://example.org/newsdesk')).rejects.toThrow();
    await expect(readTelegramSources(['https://t.me/+invite'])).rejects.toThrow();
    vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', ' ');
    expect(telegramSourceConfigured()).toBe(false);
    await expect(readTelegramSources([])).resolves.toEqual(new Map());
    await expect(readTelegramSources([source])).rejects.toThrow(/إعداد/);
    expect(outbound).not.toHaveBeenCalled();
  });

  it('reports conflicts without touching webhooks or disclosing the token in transport errors', async () => {
    outbound.mockResolvedValueOnce(Response.json({ ok: false, description: token }, { status: 409 }))
      .mockRejectedValueOnce(new Error(`POST https://api.telegram.org/bot${token}/getUpdates`));
    await expect(readTelegramSources([source])).rejects.toThrow(/Webhook/);
    await expect(readTelegramSources([source])).rejects.not.toThrow(token);
    expect(outbound).toHaveBeenCalledTimes(2);
  });
});
