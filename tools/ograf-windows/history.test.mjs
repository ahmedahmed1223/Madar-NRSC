import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHistory } from './history.mjs';
import { frameBytes, latestFrame } from './frames.mjs';

test('PGM monitor samples straight RGBA once per frame without an extra full-sized copy or a queued write', () => {
  let flush, writes = 0, copies = 0;
  const pump = latestFrame({
    on() {}, end() {},
    write(bytes, done) { writes++; flush = done; assert.equal(bytes.length, frameBytes); },
  }, () => {});
  const bitmap = Buffer.alloc(frameBytes);
  bitmap.set([32, 16, 64, 128, 0], (1920 * 2 + 2) * 4);
  const image = { getSize: () => ({ width: 1920, height: 1080 }), toBitmap() { copies++; return bitmap; } };
  assert.equal(pump.monitor(-1), null);
  pump.paint(image);
  pump.tick();
  pump.tick();
  assert.equal(writes, 1);
  assert.equal(pump.monitor(-1), null);
  flush();
  const result = pump.monitor(-1);
  assert.equal(result.pixels.length, 384 * 216 * 4);
  assert.deepEqual([...result.pixels.subarray(0, 8)], [128, 32, 64, 128, 0, 0, 0, 0]);
  assert.deepEqual(pump.monitor(result.version), { version: result.version });
  assert.equal(copies, 1);
  pump.stop();
  assert.equal(pump.monitor(result.version), null);
});

// A fake vault keeps payloads in memory. The packaged Windows test exercises real safeStorage.
function vault() {
  const memory = new Map();
  return {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(value) { const token = randomUUID(); memory.set(token, value); return Buffer.from(token); },
    async decryptStringAsync(bytes) { return { result: memory.get(bytes.toString()) }; },
  };
}
const digest = 'a'.repeat(64);
const event = { action: 'update', index: 1, layer: 2, step: 0, identity: 'fixture', values: { headline: 'تحرير محلي' } };

test('bounded encrypted history is scoped to the verified bundle and labels old sessions', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'Madar-history-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'history.bin');
  const storage = vault();
  const journal = await openHistory(file, storage);
  const session = journal.session(digest);
  for (let index = 0; index < 53; index++) assert.equal(await session.record({ ...event, index }), true);
  assert.equal(session.read().events[0].previous, false);
  assert.equal((await readFile(file)).includes(Buffer.from('تحرير محلي')), false);
  const restarted = await openHistory(file, storage);
  const events = restarted.session(digest).read().events;
  assert.equal(events.length, 50);
  assert.equal(events[0].previous, true);
  assert.equal(events[0].index, 52);
  assert.equal(events.at(-1).index, 3);
  assert.deepEqual(events[0].values, event.values);
  assert.deepEqual(restarted.session('b'.repeat(64)).read().events, []);
  assert.equal((await openHistory(file, vault())).session(digest).read().ok, false);
  await writeFile(file, 'broken');
  assert.equal((await openHistory(file, storage)).session(digest).read().ok, false);
});

test('no plaintext fallback when account protection is unavailable', async () => {
  const session = (await openHistory('', { isAsyncEncryptionAvailable: async () => false })).session(digest);
  assert.equal(await session.record(event), false);
  assert.deepEqual(session.read(), { ok: false, events: [] });
});
