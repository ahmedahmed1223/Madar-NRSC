import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Identity is resolved in the main process from the verified package, never
// from a renderer-supplied path, playlist order, title or output journal.
const maxBytes = 8 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function tableKey(table) {
  return JSON.stringify([table.cue, table.slotId, table.stateId]);
}

function normalize(table, list, content) {
  if (!Number.isSafeInteger(table?.cue) || table.cue < 0 || table.cue >= list.count) return;
  const design = content.designs[content.cues[list.first + table.cue].file];
  const { cue, slotId, stateId, selected, rows } = table;
  if (!design.catalog && (slotId != null || stateId != null)) return;
  const source = design.catalog
    ? design.catalog.states.find(state => state.slotId === slotId && state.id === stateId)
    : design;
  if (!source?.fields.length || !Array.isArray(rows) || !rows.length || rows.length > 100 ||
      !Number.isInteger(selected) || selected < 0 || selected >= rows.length) return;
  const ids = new Set();
  const data = [];
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !uuid.test(row.id) || ids.has(row.id) ||
        !Array.isArray(row.values) || row.values.length !== source.fields.length) return;
    ids.add(row.id);
    // A draft may be incomplete. It still goes through normal validation
    // before preview and TAKE. Never accept commands or output state here.
    for (const cell of row.values) {
      if (typeof cell !== 'string' || cell.length > 4096 || /[\r\n\0]/.test(cell)) return;
    }
    data.push({ id: row.id, values: row.values.slice() });
  }
  return { cue, ...(design.catalog ? { slotId, stateId } : {}), selected, rows: data };
}

async function openList(directory, digest, vault, list, content) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Expected a verified playlist digest');
  const file = join(directory, digest + '.bin');
  const tables = new Map();
  const rejected = new Set();
  let size = 0, blocked = false, revision = 0, saved = 0, batch, writing;
  function put(table, restoring) {
    const safe = normalize(table, list, content);
    if (!safe) return false;
    const key = tableKey(safe);
    const previous = tables.get(key);
    if (restoring && previous) return false;
    const bytes = Buffer.byteLength(JSON.stringify(safe)) + 1;
    const next = size - (previous?.bytes ?? 0) + bytes;
    if (next > maxBytes - 4096) return false;
    size = next;
    tables.delete(key);
    tables.set(key, { table: safe, bytes });
    return true;
  }
  try {
    if (!await vault.isAsyncEncryptionAvailable()) throw Error();
    const info = await stat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info) {
      if (!info.isFile() || info.size > maxBytes) throw Error();
      const { result } = await vault.decryptStringAsync(await readFile(file));
      const payload = JSON.parse(result);
      if (payload?.version !== 1 || payload.digest !== digest || !Array.isArray(payload.tables) ||
          !payload.tables.every(table => put(table, true))) throw Error();
    }
  } catch {
    // Never overwrite a draft that the current account could not decode.
    blocked = true;
    tables.clear();
  }
  const values = () => Array.from(tables.values(), item => item.table);
  async function write() {
    const temporary = file + '.' + randomUUID() + '.part';
    try {
      const bytes = await vault.encryptStringAsync(JSON.stringify({ version: 1, digest, tables: values() }));
      if (!bytes.length || bytes.length > maxBytes) return false;
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, bytes, { flush: true, flag: 'wx' });
      await rename(temporary, file);
      return true;
    } catch {
      await unlink(temporary).catch(() => {});
      return false;
    }
  }
  // One writer per file. Edits arriving during encryption are included in a
  // following snapshot, never acknowledged by an older in-flight write.
  function drain() {
    if (writing) return writing;
    writing = (async () => {
      try {
        while (saved !== revision) {
          const target = revision;
          if (!await write()) return false;
          saved = target;
        }
        return true;
      } finally { writing = undefined; }
    })();
    return writing;
  }
  function flush() {
    if (batch) {
      clearTimeout(batch.timer);
      const { resolve } = batch;
      batch = undefined;
      const result = drain();
      resolve(result);
      return result;
    }
    return writing ?? (saved === revision ? Promise.resolve(true) : drain());
  }
  return {
    read: () => ({ ok: !blocked, tables: values(), unsaved: saved !== revision }),
    save(table) {
      if (blocked || !put(table, false)) {
        if (Number.isSafeInteger(table?.cue)) rejected.add(tableKey(table));
        return false;
      }
      rejected.delete(tableKey(table));
      revision++;
      if (writing) return writing;
      if (!batch) {
        const { promise, resolve } = Promise.withResolvers();
        batch = { promise, resolve, timer: setTimeout(flush, 200) };
      }
      return batch.promise;
    },
    dirty: () => saved !== revision || !!rejected.size,
    flush: async () => await flush() && !rejected.size,
  };
}

export async function openPlaylistRows(directory, digests, vault, content) {
  if (digests.length !== content.playlists.length || new Set(digests).size !== digests.length) {
    throw Error('Invalid playlist set');
  }
  const lists = await Promise.all(digests.map((digest, index) =>
    openList(directory, digest, vault, content.playlists[index], content)));
  return {
    read: () => lists.map(list => list.read()),
    save: (index, table) => Number.isInteger(index) && index >= 0 && index < lists.length && lists[index].save(table),
    dirty: () => lists.some(list => list.dirty()),
    flush: async () => (await Promise.all(lists.map(list => list.flush()))).every(Boolean),
  };
}
