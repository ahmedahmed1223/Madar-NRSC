import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer } from '../helpers';
import { pollWires } from '../../src/server/wires';

const cfg = { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: false };
let telegram: string;
let botId = 123456;
const bearer = 'fixture-x-polling';
const outbound = vi.fn<typeof fetch>();
let server: Awaited<ReturnType<typeof createTestServer>>;
let offsets: (number | undefined)[];

beforeEach(async () => {
  telegram = `${botId++}:fixture-polling`;
  vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', telegram);
  vi.stubEnv('MADAR_X_BEARER_TOKEN', bearer);
  offsets = [];
  const date = Math.floor(Date.now() / 1000);
  const channel = (username: string, id: number, update_id: number) => ({
    update_id, channel_post: {
      chat: { id, type: 'channel', username }, date, message_id: 42, text: 'تغطية محلية\n' + username,
    },
  });
  vi.stubGlobal('fetch', outbound.mockReset().mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === `https://api.telegram.org/bot${telegram}/getUpdates`) {
      offsets.push(JSON.parse(String(init?.body)).offset);
      // Replay the same post IDs with new update IDs, as for a redelivery or edit.
      const start = offsets.at(-1) ?? 10;
      return Response.json({ ok: true, result: [
        channel('NorthDesk', -101, start), channel('SouthDesk', -102, start + 1), channel('OffDesk', -103, start + 2),
      ] });
    }
    if (url.origin === 'https://api.x.com' && new Headers(init?.headers).get('Authorization') === 'Bearer ' + bearer) {
      if (url.pathname === '/2/users/by/username/NewsDesk') return Response.json({ data: { id: '1001', username: 'NewsDesk' } });
      if (url.pathname === '/2/users/1001/tweets') return Response.json({
        data: [{ id: '42', text: 'تغطية محلية\nمنصة X', created_at: new Date(date * 1000).toISOString() }],
      });
    }
    throw new Error('Unexpected outbound request');
  }));

  server = await createTestServer();
  for (const row of server.db.listCollection('sources')) {
    if (row.d.feedEnabled) server.db.writeRow('sources', row.id, { ...row.d, feedEnabled: false }, row.p, null);
  }
  const sources = [
    ['north', 'telegram', 'https://t.me/NorthDesk', true],
    ['south', 'telegram', 'https://t.me/SouthDesk', true],
    ['off', 'telegram', 'https://t.me/OffDesk', false],
    ['x', 'x', 'https://x.com/NewsDesk', true],
    ['manual', 'whatsapp', 'https://whatsapp.com/channel/123456789', false],
  ] as const;
  for (const [index, [name, monitorTransport, feedUrl, feedEnabled]] of sources.entries()) {
    const id = 'fixture-' + name;
    server.db.writeRow('sources', id, {
      id, name, monitorTransport, feedUrl, feedEnabled,
      monitorRule: { recipient: 'user', id: 'usr-2', keywords: ['تغطية'] },
    }, index, null);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  server.close();
});

const stored = () => server.db.listCollection('wires').map(row => row.d).filter(wire => wire.sourceId.startsWith('fixture-'));

it('polls Telegram once per batch and X once per account, omitting WhatsApp and deduplicating both wires and notices', async () => {
  const first = pollWires(server.db, cfg);
  expect(pollWires(server.db, cfg)).toBe(first);
  expect(await first).toMatchObject(['north', 'south', 'x'].map(name => ({ sourceId: 'fixture-' + name, ok: true, added: 1 })));
  const initial = stored();
  expect(initial.map(item => item.link).sort()).toEqual([
    'https://t.me/northdesk/42', 'https://t.me/southdesk/42', 'https://x.com/NewsDesk/status/42',
  ]);
  const second = await pollWires(server.db, cfg);
  expect(second).toMatchObject(['north', 'south', 'x'].map(name => ({ sourceId: 'fixture-' + name, ok: true, added: 0 })));
  expect(stored()).toEqual(initial);
  expect(offsets).toEqual([undefined, 13]);
  expect(outbound).toHaveBeenCalledTimes(6);
  expect(outbound.mock.calls.some(([input]) => String(input).includes('whatsapp'))).toBe(false);
  const notices = server.db.listCollection('notifications').map(row => row.d).filter(notice =>
    notice.userId === 'usr-2' && initial.some(item => notice.linkUrl === '/wires/' + item.id));
  expect(notices).toHaveLength(3);
  const visible = JSON.stringify([initial, second, notices]);
  expect(visible).not.toContain(telegram);
  expect(visible).not.toContain(bearer);
});

it('replays an incomplete Telegram write without blocking X or duplicating already committed channels', async () => {
  const lock = server.db.lockMeta.bind(server.db);
  const fail = vi.spyOn(server.db, 'lockMeta').mockImplementation((key, initial) => {
    if (key === 'wire-ingest:fixture-south') throw new Error('تعذر حفظ المصدر التجريبي');
    return lock(key, initial);
  });
  expect(await pollWires(server.db, cfg)).toMatchObject([
    { ok: true, added: 1 }, { ok: false, added: 0 }, { ok: true, added: 1 },
  ]);
  fail.mockRestore();
  expect(await pollWires(server.db, cfg)).toMatchObject([
    { ok: true, added: 0 }, { ok: true, added: 1 }, { ok: true, added: 0 },
  ]);
  expect(offsets).toEqual([undefined, undefined]);
  expect(stored()).toHaveLength(3);
});
