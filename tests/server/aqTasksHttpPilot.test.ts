import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import testRequest from 'supertest';
import { expect, it, vi } from 'vitest';
import { PATH } from '../../src/server/aqTasksPhase1';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { createTestServer } from '../helpers';
import { pilotPostgresUrl, startAqHttpPilot, type PilotOptions } from './fixtures/aqTasksHttpPilot';

const timestamp = '2026-12-08T12:15:00Z';
const batchId = 'aqb_01M9AS87D034KV5Q631FBFAXY7';
const itemId = 'aqi_montage_task_native_pilot';
const origin = 'https://aq-training.invalid';
const a = generateKeyPairSync('ed25519');
const b = generateKeyPairSync('ed25519');
const publicKey = (key: typeof a.publicKey) => key.export({ format: 'pem', type: 'spki' }).toString();
const aId = 'training-a';
const bId = 'training-b';
const item = { itemId, kind: 'montage_task', occurredAt: timestamp, employee: { aqUserId: 57 }, department: { aqId: 9 },
  title: 'مادة تدريبية فقط', link: origin + '/?open=ep:89', metrics: { plannedSec: 0, actualSec: 8, delaySec: 2 } };
const badItem = { ...item, itemId: 'aqi_montage_task_invalid_metric', metrics: { plannedSec: 0 } };
const unknownItem = { ...item, itemId: 'aqi_desk_item_written_unknown_17', kind: 'desk_item_written',
  employee: { aqUserId: 999 }, link: origin + '/?open=desk:17', metrics: { readSec: 4, videoSec: 0 } };
const encode = (items: unknown[] = [item, badItem, unknownItem], id = batchId) => JSON.stringify({ contract: 'aq-madar/v1', batchId: id, sentAt: timestamp, items });
function signed(keyId = aId, key = a.privateKey, body = encode(), time = timestamp) {
  const digest = createHash('sha256').update(body).digest('hex');
  const message = ['aq-madar/v1', keyId, 'POST', PATH, time, digest].join('\n');
  return { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AQ-Key-Id': keyId,
    'X-AQ-Timestamp': time, 'X-AQ-Signature': sign(null, Buffer.from(message), key).toString('base64url') }, body };
}

async function run(engine: 'sqlite' | 'postgresql') {
  const postgresUrl = engine === 'postgresql' ? pilotPostgresUrl() : undefined;
  const dir = mkdtempSync(join(tmpdir(), 'madar-aq-http-pilot-'));
  const schema = 'qa_aq_pilot_' + randomBytes(6).toString('hex');
  const options: PilotOptions = {
    dir, engine, schema, now: Date.parse(timestamp),
    connections: [
      { keyId: aId, connectionId: 'pilot-a', origin, publicKey: publicKey(a.publicKey), employeeId: 'fixture-a' },
      { keyId: bId, connectionId: 'pilot-b', origin, publicKey: publicKey(b.publicKey), employeeId: 'fixture-b' },
    ],
  };
  let pilot: Awaited<ReturnType<typeof startAqHttpPilot>> | undefined;
  try {
    pilot = await startAqHttpPilot({ ...options, failReceiptOnce: true, dropFirstReply: true });
    const address = pilot.address;
    // The producer saves these exact bytes before changing address; no old receiver sees them.
    const neverArrivedId = 'aqb_01M9AS87D034KV5Q631FBFAXY9';
    const neverArrivedItem = { ...item, itemId: 'aqi_news_montage_ready_17', kind: 'news_montage_ready',
      link: origin + '/?open=xl:17', metrics: { videoSec: 0 } };
    const neverArrived = encode([neverArrivedItem], neverArrivedId);
    expect(await pilot.inspect(['pilot-a'], neverArrivedId, neverArrivedItem.itemId)).toEqual({ itemEmployees: [null], receipts: [null] });
    const ambiguous = encode([item, { ...badItem, itemId }]);
    expect((await fetch(address + PATH, signed(aId, a.privateKey, ambiguous))).status).toBe(400);
    expect((await fetch(address + PATH, signed(aId, b.privateKey))).status).toBe(401);
    expect(await pilot.inspect(['pilot-a', 'pilot-b'], batchId, itemId)).toEqual({ itemEmployees: [null, null], receipts: [null, null] });
    expect((await fetch(address + PATH, signed())).status).toBe(503);
    expect(await pilot.inspect(['pilot-a', 'pilot-b'], batchId, itemId)).toEqual({ itemEmployees: [null, null], receipts: [null, null] });
    await expect(fetch(address + PATH, signed())).rejects.toThrow();
    const before = await pilot.inspect(['pilot-a', 'pilot-b'], batchId, itemId);
    expect(before.itemEmployees).toEqual(['fixture-a', null]);
    expect(before.receipts[0]).toMatchObject({ accepted: 1, duplicate: 0, rejected: [{ index: 1, code: 'invalid_metrics' }, { index: 2, code: 'unknown_employee' }] });
    await pilot.close();
    pilot = undefined;

    pilot = await startAqHttpPilot(options);
    const restartUrl = pilot.address + PATH;
    const retry = await fetch(restartUrl, signed(aId, a.privateKey, encode(), '2026-12-08T12:16:00Z'));
    expect(retry.status).toBe(200);
    const official = { batchId, accepted: 1, duplicates: 0, rejected: [{ itemId: badItem.itemId, reason: 'invalid_metrics' }, { itemId: unknownItem.itemId, reason: 'unknown_employee' }] };
    expect(await retry.json()).toEqual(official);
    const edited = encode([{ ...unknownItem, title: 'تعديل خلال انتظار الربط' }], 'aqb_01M9AS87D034KV5Q631FBFAXY1');
    const conflict = await fetch(restartUrl, signed(aId, a.privateKey, edited));
    expect(await conflict.json()).toMatchObject({ accepted: 0, rejected: [{ itemId: unknownItem.itemId, reason: 'item_conflict' }] });
    const carried = await fetch(restartUrl, signed(aId, a.privateKey, neverArrived, '2026-12-08T12:16:00Z'));
    expect(carried.status).toBe(200);
    expect(await carried.json()).toEqual({ batchId: neverArrivedId, accepted: 1, duplicates: 0, rejected: [] });
    const freshId = 'aqb_01M9AS87D034KV5Q631FBFAXY8';
    const fresh = await fetch(restartUrl, signed(aId, a.privateKey, encode([item], freshId)));
    expect(await fresh.json()).toEqual({ batchId: freshId, accepted: 0, duplicates: 1, rejected: [] });
    expect((await fetch(restartUrl, signed(aId, a.privateKey, encode([{ ...item, title: 'عنوان مختلف' }])))).status).toBe(409);
    const bReply = await fetch(restartUrl, signed(bId, b.privateKey));
    expect(bReply.status).toBe(200);
    expect(await bReply.json()).toEqual(official);
    const after = await pilot.inspect(['pilot-a', 'pilot-b'], batchId, itemId);
    expect(after.itemEmployees).toEqual(['fixture-a', 'fixture-b']);
    expect(after.receipts).toEqual([before.receipts[0], before.receipts[0]]);
  } finally {
    try { await pilot?.close(); } finally {
      try {
        if (postgresUrl) {
          const cleanup = new PostgresDatabase(postgresUrl, { schema, acquireAppLock: false });
          try { cleanup.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); } finally { cleanup.close(); }
        }
      } finally { rmSync(dir, { force: true, recursive: true }); }
    }
  }
}

it('proves signed full HTTP + SQLite receipt rollback, lost response, restart and A/B source isolation', () => run('sqlite'), 30_000);
const nativeRequested = process.env.TEST_DATABASE_ENGINE === 'postgresql' || !!process.env.POSTGRES_TEST_URL;
it.skipIf(!nativeRequested)('proves the identical full HTTP journey on native PostgreSQL without blocking the HTTP process', () => run('postgresql'), 60_000);

it('cannot start a fixture in another directory or outside test mode', async () => {
  const options: PilotOptions = {
    engine: 'sqlite', dir: process.cwd(), now: Date.parse(timestamp), schema: 'qa_aq_pilot_000000000001', connections: [],
  };
  await expect(startAqHttpPilot(options)).rejects.toThrow('disposable data directory');
  vi.stubEnv('NODE_ENV', 'production');
  try { await expect(startAqHttpPilot(options)).rejects.toThrow('isolated test workspace'); }
  finally { vi.unstubAllEnvs(); }
});

it('has no AQ ingestion route in the ordinary Madar application', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const input = signed();
    await testRequest(fixture.app).post(PATH).set({ ...input.headers, 'X-NRCS-Client': 'web' }).send(input.body).expect(404);
  } finally { fixture.close(); }
});
