// No TCP listener, Docker socket, host credentials or queue mount in the renderer.
// The supervisor accepts one renderer at a time. Each container handles one
// bounded stdin stream and exits. Only the supervisor knows the lease.
import { createServer, createConnection } from 'node:net';
import { chmod, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

export const maxReply = 45 * 1024 * 1024;
export async function openBroker(path) {
  await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  let current, busy = false;
  const server = createServer({ allowHalfOpen: true }, socket => {
    if (current) return socket.destroy();
    current = socket;
    socket.on('error', () => socket.destroy());
    socket.on('end', () => { if (!busy) socket.destroy(); });
    socket.on('close', () => { if (current === socket) current = undefined; });
  });
  server.listen(path);
  await once(server, 'listening');
  await chmod(path, 0o660);
  return {
    ready: () => !!current && !current.destroyed && !busy,
    close() { current?.destroy(); server.close(); },
    async render(source, signal) {
      while (!current || current.destroyed || busy) await wait(100, undefined, { signal });
      busy = true;
      const socket = current;
      const abort = () => socket.destroy();
      signal.addEventListener('abort', abort, { once: true });
      try {
        signal.throwIfAborted();
        if (source.length < 1 || source.length > 1048576) throw Error('Bad project size');
        const header = Buffer.alloc(4);
        header.writeUInt32BE(source.length);
        socket.write(Buffer.concat([header,source]));
        const chunks = [];
        let size = 0;
        for await (const chunk of socket) {
          if ((size += chunk.length) > maxReply) throw Error('Oversized worker reply');
          chunks.push(chunk);
        }
        signal.throwIfAborted();
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } finally {
        signal.removeEventListener('abort', abort);
        socket.destroy();
        busy = false;
      }
    },
  };
}

export async function connectRenderer(path) {
  for (;;) {
    const socket = createConnection({ path, allowHalfOpen: true });
    try {
      await once(socket, 'connect');
      return socket;
    } catch (error) {
      socket.destroy();
      if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
      await wait(500);
    }
  }
}
