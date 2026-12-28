import { randomUUID } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';

// One bounded encrypted file per Windows profile, never a copy of the ZIP, a path or a device selection.
const maxEvents = 50;
const maxBytes = 2 * 1024 * 1024;
const actions = new Set(['play', 'update', 'next', 'stop', 'cut', 'cut-all',
  'template.action', 'graphic.action', 'goto',
  'transition.take','transition.patch','transition.out','transition.clear','loop.pause','loop.resume','loop.next']);
function valid(event) {
  if (!actions.has(event?.action) || Buffer.byteLength(JSON.stringify(event)) > 32768) return false;
  if (event.action === 'cut-all') return true;
  return typeof event.identity === 'string' && event.identity.length <= 2048 &&
    Number.isSafeInteger(event.index) && event.index >= 0 &&
    Number.isInteger(event.layer) && event.layer >= 0 && event.layer < 100 &&
    (event.step == null || Number.isInteger(event.step) && event.step >= 0 && event.step < 1000);
}

export async function openHistory(file, vault) {
  let events = [], ok = false, queue = Promise.resolve(), waiting = 0;
  try {
    if (!await vault.isAsyncEncryptionAvailable()) throw Error();
    const info = await stat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info) {
      if (!info.isFile() || info.size > maxBytes) throw Error();
      const { result } = await vault.decryptStringAsync(await readFile(file));
      const saved = JSON.parse(result);
      if (saved?.version !== 1 || !Array.isArray(saved.events) || saved.events.length > maxEvents ||
          !saved.events.every(row => typeof row.sessionId === 'string' && /^[a-f0-9]{64}$/.test(row.digest) &&
            Number.isSafeInteger(row.time) && valid(row.event))) throw Error();
      events = saved.events;
    }
    ok = true;
  } catch { /* Unavailable protection or unreadable history must not affect the frame pump. */ }
  return {
    session(digest) {
      if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Expected a checked rundown digest');
      const sessionId = randomUUID();
      return {
        read() {
          return { ok, events: ok ? events.filter(row => row.digest === digest)
            .map(row => ({ ...row.event, previous: row.sessionId !== sessionId, time: row.time })) : [] };
        },
        async record(event) {
          if (!ok || !valid(event)) return false;
          // Do not let a slow disk create an unbounded queue or stall an output command.
          if (waiting >= 8) { ok = false; return false; }
          waiting++;
          const row = { event, time: Date.now(), sessionId, digest };
          queue = queue.then(async () => {
            if (!ok) return false;
            const next = [row, ...events].slice(0, maxEvents);
            const encrypted = await vault.encryptStringAsync(JSON.stringify({ version: 1, events: next }));
            if (encrypted.length > maxBytes) throw Error();
            await writeFile(file + '.part', encrypted, { flush: true });
            await rename(file + '.part', file);
            events = next;
            return true;
          }).catch(() => { ok = false; return false; }).finally(() => { waiting--; });
          return queue;
        },
      };
    },
  };
}
