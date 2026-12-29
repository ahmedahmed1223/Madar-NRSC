// Main process only. Local saves never depend on a removable disk or share.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, readdir, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { atomicWrite, createLibrary, decodeSnapshot } from './desktop.mjs';

const keep = 5;
const suffix = '.madarplayout';
const backupName = /^(\d{13})\.madarplayout$/;
const mirrorName = /^Madar-Playout-[a-f0-9-]{36}\.madarplayout$/;
const mb = 1024 * 1024;

async function bounded(file, limit) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > limit) throw Error('Unexpected backup file');
  return readFile(file);
}

export function canRecover(report, armed, output) {
  return report?.state === 'idle' && armed === false && !report.currentId && !report.cueId &&
    !report.taking && !report.mixer?.owned && !report.mixer?.moving && !report.audioDesk?.mic &&
    !report.graphicsLinked && !report.mix?.bedSrc && !report.mix?.overlay?.visible &&
    (output === 'off' || output === 'error');
}

export async function createPlaylistStorage({ data, storage, notify = () => {} }) {
  const primary = join(data, 'playout-v1.json');
  const settings = join(data, 'playout-location.bin');
  const history = join(data, 'playout-backups');
  let location, invalid = false, warning = false, fallback = false;
  let pending, writing, entries = [];
  try {
    const config = JSON.parse(storage.decryptString(await bounded(settings, 65536)));
    if (config !== null) {
      if (!isAbsolute(config.folder) || !mirrorName.test(config.name)) throw Error('Invalid destination');
      location = config;
    }
  } catch (error) { invalid = error.code !== 'ENOENT'; }
  try {
    entries = (await readdir(history)).filter(name => backupName.test(name)).sort().reverse();
  } catch (error) { warning = error.code !== 'ENOENT'; }

  function status() {
    return {
      folder:location ? basename(location.folder) || location.folder : '',
      invalid, warning, fallback, copying:!!writing,
      backups:entries.slice(0,keep).map(id => ({id, at: Number(id.slice(0,13))})),
    };
  }
  function publish() {
    try { notify(status()); } catch { /* A closed renderer must not affect a successful save. */ }
  }
  // Keep just the most recent queued copy while a slow destination is busy.
  function mirror(sealed) {
    if (!location) return;
    pending = { location, sealed };
    if (writing) return;
    writing = (async () => {
      while (pending) {
        const next = pending;
        pending = undefined;
        try {
          await atomicWrite(join(next.location.folder,next.location.name), next.sealed);
          if (location === next.location) fallback = false;
        } catch { if (location === next.location) fallback = true; }
      }
      writing = undefined;
      publish();
    })();
  }
  async function rotate(sealed) {
    await mkdir(history,{ recursive:true });
    if (!(await lstat(history)).isDirectory()) throw Error('Invalid history directory');
    const stamp = Math.max(Date.now(), Number(entries[0]?.slice(0,13) || 0)+1);
    const name = stamp + suffix;
    await atomicWrite(join(history,name),sealed);
    entries.unshift(name);
    while (entries.length > keep) {
      await unlink(join(history,entries.at(-1))).catch(error => { if (error.code !== 'ENOENT') throw error; });
      entries.pop();
    }
  }
  async function save(file, text) {
    // Preserve a valid pre-upgrade playlist before the first edit.
    if (!entries.length) {
      try {
        const original = (await bounded(primary,32*mb)).toString();
        decodeSnapshot(original,storage);
        await rotate(storage.encryptString(original));
      } catch (error) { if (error.code !== 'ENOENT') warning = true; }
    }
    await atomicWrite(file,text);
    try {
      const sealed = storage.encryptString(text);
      mirror(sealed);
      await rotate(sealed);
      warning = false;
    } catch { warning = true; }
    publish();
  }
  const library = await createLibrary(primary,storage,undefined,save);
  async function select(folder) {
    await library.flush();
    const next = folder === null ? null : {
      folder:await realpath(folder), name:'Madar-Playout-' + randomUUID() + suffix,
    };
    if (next && !(await lstat(next.folder)).isDirectory()) throw Error('Invalid folder');
    if (next && next.folder === location?.folder) next.name = location.name;
    await atomicWrite(settings,storage.encryptString(JSON.stringify(next)));
    location = next;
    pending = undefined;
    invalid = fallback = false;
    if (location && !library.readError) {
      try {
        const text = (await bounded(primary,32*mb)).toString();
        decodeSnapshot(text,storage);
        mirror(storage.encryptString(text));
      } catch (error) { fallback = error.code !== 'ENOENT'; }
    }
    publish();
  }
  async function flush() {
    await library.flush();
    await writing;
  }
  // Called after independent operator confirmation, with playback blocked.
  // Keep the replaced file intact, even if the current profile cannot open it.
  async function recover(id, stillIdle = () => true) {
    await library.flush();
    const source = id === 'external' && location && !writing
      ? join(location.folder,location.name)
      : entries.slice(0,keep).includes(id) && join(history,id);
    if (!source || !stillIdle()) throw Error('Recovery unavailable');
    const text = storage.decryptString(await bounded(source,40*mb));
    decodeSnapshot(text,storage);
    const previous = join(data,'playout-before-restore-'+randomUUID()+'.json');
    try { await copyFile(primary,previous,constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!stillIdle()) throw Error('Playout no longer idle');
    await atomicWrite(primary,text);
  }
  return { library, status, select, recover, flush };
}
