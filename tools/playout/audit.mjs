// Main process only. The renderer never gets a path, a file handle or raw log data.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { atomicWrite } from './desktop.mjs';

const mb = 1024 * 1024, day = 86400000;
const maxArchives = 100, maxBytes = 512 * mb, maxQueue = 2048;
const defaults = { sizeMB:10, days:30, archive:true };
const archiveName = /^audit-(\d{13})-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.jsonl(\.gz(?:\.tmp)?)?$/;
const identifiers = ['id','rowId','listId','currentId','cueId','loopId','requestId','groupId'];
const codes = ['state','action','outcome','mode','type','reason','code','cueState','output','source','target','end'];
const numbers = ['count','rows','take','position','inSec','outSec','duration','bytes','elapsedMs','dropped','index','expectedOut','from','to'];
const flags = ['ok','muted','automatic','armed','active','scheduled','training','enabled'];

function encode(session, kind, fields) {
  if (typeof kind !== 'string' || !/^[a-z][a-z0-9_.-]{0,47}$/i.test(kind)) return;
  const event = { at:new Date().toISOString(), session, kind };
  for (const key of identifiers) {
    const id = fields[key];
    if (typeof id === 'string' && /^[a-z0-9_-]{1,64}$/i.test(id)) event[key] = id;
  }
  for (const key of codes) {
    const code = fields[key];
    if (typeof code === 'string' && /^[a-z][a-z0-9_-]{0,39}$/i.test(code)) event[key] = code;
  }
  for (const key of numbers) if (Number.isFinite(fields[key])) event[key] = fields[key];
  for (const key of flags) if (typeof fields[key] === 'boolean') event[key] = fields[key];
  return JSON.stringify(event) + '\n';
}

function settings(input, previous) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const { sizeMB, days, archive } = { ...previous, ...input };
  if (Number.isInteger(sizeMB) && sizeMB >= 1 && sizeMB <= 100 &&
      Number.isInteger(days) && days >= 1 && days <= 365 && typeof archive === 'boolean') {
    return { sizeMB, days, archive };
  }
}

async function localFile(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe audit file');
    return stat;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// A crash during append can leave a torn record. Only inspect one bounded tail.
async function repairTail(file, size) {
  if (!size) return 0;
  const handle = await open(file, 'r+');
  try {
    const tail = Buffer.alloc(Math.min(size, 4096));
    const { bytesRead } = await handle.read(tail, 0, tail.length, size - tail.length);
    if (bytesRead !== tail.length) throw Error('Audit file changed');
    const end = tail.lastIndexOf(10);
    if (end < 0 && size > tail.length) throw Error('Invalid audit data');
    const valid = size - tail.length + end + 1;
    if (valid < size) await handle.truncate(valid);
    return valid;
  } finally { await handle.close(); }
}

async function compress(file) {
  const target = file + '.gz', temp = target + '.tmp';
  // Recover either side of the atomic publication boundary.
  if (await localFile(temp)) await unlink(temp);
  if (!await localFile(target)) {
    await pipeline(createReadStream(file), createGzip({level:1}), createWriteStream(temp,{flags:'wx',mode:0o600}));
    await rename(temp, target);
  }
  await unlink(file);
}

export function createAudit(folder) {
  const current = join(folder, 'current.jsonl'), config = join(folder, 'settings.json');
  const session = randomUUID();
  let options = defaults, ready = false, bytes = 0, last = 0, expires = Infinity;
  let archives = 0, archiveBytes = 0, dropped = 0, queued = 0, error = '', configError = '';
  let pending = [], timer, upkeep, nextCheck = Infinity, tail = Promise.resolve();
  const status = () => ({ ...options, bytes, archives, archiveBytes, queued, dropped, session, error:error || configError });
  const utcDay = time => Math.floor(time / day);

  async function maintain() {
    const now = Date.now(), expiry = now - options.days * day;
    const entries = [], unfinished = [];
    for (const name of await readdir(folder)) {
      const match = archiveName.exec(name);
      if (!match) continue;
      const path = join(folder,name);
      const info = await localFile(path);
      if (!info) continue;
      if (match[2] === '.gz.tmp' || Number(match[1]) <= expiry) {
        await unlink(path);
      } else if (!match[2]) {
        unfinished.push(path);
      }
    }
    for (const path of unfinished) await compress(path);
    for (const name of await readdir(folder)) {
      const match = archiveName.exec(name);
      if (match?.[2] !== '.gz') continue;
      const path = join(folder,name);
      const info = await localFile(path);
      if (info) entries.push({ path, size:info.size, time:Number(match[1]) });
    }
    archives = archiveBytes = 0;
    expires = Infinity;
    for (const entry of entries.sort((a,b)=>b.time-a.time)) {
      if (archives >= maxArchives || archiveBytes + entry.size > maxBytes) await unlink(entry.path);
      else {
        archives++;
        archiveBytes += entry.size;
        expires = Math.min(expires,entry.time + options.days * day);
      }
    }
  }

  async function rotate() {
    if (bytes) {
      if ((await localFile(current))?.size !== bytes) throw Error('Audit file changed');
      if (options.archive && last > Date.now() - options.days * day)
        await rename(current,join(folder,'audit-' + Math.trunc(last) + '-' + randomUUID() + '.jsonl'));
      else await unlink(current);
      bytes = 0;
    }
    await maintain();
  }

  // A quiet 24/7 desk must also expire logs. Wake at midnight UTC or the
  // earliest archive expiry, without keeping Electron alive during shutdown.
  function schedule() {
    const due = Math.min(bytes ? (utcDay(last)+1)*day : Infinity, expires);
    if (nextCheck === due) return;
    clearTimeout(upkeep);
    nextCheck = due;
    if (!Number.isFinite(due)) return;
    upkeep = setTimeout(() => {
      nextCheck = Infinity;
      void run();
    }, Math.max(1,Math.min(day,due-Date.now())));
    upkeep.unref?.();
  }

  async function initialize() {
    await mkdir(folder, { recursive:true, mode:0o700 });
    if (!(await lstat(folder)).isDirectory()) throw Error('Invalid audit directory');
    const saved = await localFile(config);
    let parsed;
    if (saved && saved.size <= 1024) {
      try { parsed = settings(JSON.parse(await readFile(config,'utf8')), defaults); }
      catch (err) { if (!(err instanceof SyntaxError)) throw err; }
    }
    options = parsed || defaults;
    configError = saved && !parsed ? 'INVALID_CONFIG' : '';
    const log = await localFile(current);
    last = log?.mtimeMs ?? Date.now();
    if (log && last <= Date.now() - options.days * day) {
      await unlink(current);
      bytes = 0;
    } else bytes = await repairTail(current,log?.size);
    if (bytes && (utcDay(last) !== utcDay(Date.now()) || bytes >= options.sizeMB * mb)) await rotate();
    else await maintain();
    ready = true;
  }

  // One serialized writer owns all file changes. Config/rotate/flush are ordering
  // barriers, while record() only snapshots a small, bounded payload in memory.
  function run(work) {
    tail = tail.then(async () => {
      try {
        if (!ready) await initialize();
        else if (bytes && utcDay(Date.now()) !== utcDay(last)) await rotate();
        else if (Date.now() >= expires) await maintain();
        await work?.();
        schedule();
        if (work) error = '';
      } catch (err) {
        error = /^[A-Z_]{2,32}$/.test(err?.code) ? err.code : 'IO_ERROR';
        ready = false;
      }
      return status();
    });
    return tail;
  }

  function dispatch() {
    if (!pending.length) return;
    clearTimeout(timer);
    timer = undefined;
    const batch = pending;
    pending = [];
    let written = 0;
    run(async () => {
      const stat = await localFile(current);
      if ((stat?.size || 0) !== bytes) throw Error('Audit file changed');
      while (written < batch.length) {
        let until = written, size = 0;
        while (until < batch.length && bytes + size + batch[until].length <= options.sizeMB * mb) {
          size += batch[until++].length;
        }
        if (size) {
          // All accepted fields and timestamps are ASCII: length equals bytes.
          await appendFile(current,batch.slice(written,until).join(''),{mode:0o600});
          bytes += size;
          last = Date.now();
          written = until;
        }
        if (written < batch.length) await rotate();
      }
    });
    tail = tail.then(() => {
      queued -= batch.length;
      dropped += batch.length-written;
      return status();
    });
  }

  function record(kind, fields = {}) {
    if (queued >= maxQueue) { dropped++; return false; }
    let text;
    try { text = encode(session,kind,fields); } catch { return false; }
    if (!text) return false;
    pending.push(text);
    queued++;
    if (pending.length >= 128) dispatch();
    else timer ??= setTimeout(dispatch,250);
    return true;
  }
  function barrier(work) {
    dispatch();
    return run(work);
  }
  function configure(input) {
    return barrier(async () => {
      const next = settings(input,options);
      if (!next) throw Object.assign(Error('Invalid settings'),{code:'INVALID_CONFIG'});
      await atomicWrite(config,JSON.stringify(next));
      options = next;
      configError = '';
      if (bytes >= options.sizeMB * mb) await rotate();
      else await maintain();
    });
  }
  void run();
  return { record, info:() => barrier(), flush:() => barrier(), configure, rotate:() => barrier(rotate) };
}
