import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';

// Both native operations must use the same package-pinned Windows executable.
export async function verifyNative(file, pinPath) {
  try {
    const pin = (await readFile(pinPath, 'utf8')).trim();
    if (/^[a-f0-9]{64}$/.test(pin) && (await lstat(file)).isFile() &&
        createHash('sha256').update(await readFile(file)).digest('hex') === pin) return;
  } catch { /* Missing or unreadable is also an untrusted package. */ }
  throw Error('native');
}

// UTF-8 JSON line, then exactly size bytes. Never forward stderr, the header
// or Windows account data into a webContents. Bound allocations before copying.
export function studioReader(file, pinPath, launch) {
  return async (request, signal, limit) => {
    await verifyNative(file, pinPath);
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = launch(file, ['--studio-read'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let line = Buffer.alloc(0), header, bytes, offset = 0, done = false;
      const fail = () => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', fail);
        reject(Error('studio-read'));
        child.kill();
      };
      signal.addEventListener('abort', fail, { once: true });
      child.once('error', fail);
      child.stdin.on('error', fail);
      child.stdout.on('error', fail);
      child.stdout.on('data', chunk => {
        if (done) return;
        if (!header) {
          const newline = chunk.indexOf(10);
          const length = newline === -1 ? chunk.length : newline;
          if (line.length + length > 1024) return fail();
          line = Buffer.concat([line, chunk.subarray(0, length)]);
          if (newline === -1) return;
          try { header = JSON.parse(line.toString('utf8')); } catch { return fail(); }
          if (!Number.isInteger(header?.status) || header.status < 100 || header.status > 599 ||
              !Number.isSafeInteger(header.size) || header.size < 0 ||
              header.size > (header.status === 200 ? limit : 2 * 1024 * 1024)) return fail();
          bytes = Buffer.alloc(header.size);
          chunk = chunk.subarray(newline + 1);
        }
        if (offset + chunk.length > bytes.length) return fail();
        offset += chunk.copy(bytes, offset);
      });
      child.once('close', code => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', fail);
        if (code !== 0 || !header || offset !== bytes.length) reject(Error('studio-read'));
        else resolve({ status: header.status, sha256: header.sha256, bytes });
      });
      child.stdin.end(JSON.stringify(request) + '\n');
    });
  };
}

