import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { measureLocalStorage } from '../../src/server/storageFootprint';

it('does not confuse adjacent high 64-bit file identities that collapse as Numbers', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'madar-inode-precision-'));
  try {
    const uploads = path.join(directory, 'uploads');
    await fs.mkdir(uploads);
    await fs.writeFile(path.join(uploads, 'first'), Buffer.alloc(21));
    await fs.writeFile(path.join(uploads, 'second'), Buffer.alloc(32));
    const original = fs.lstat;
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (filename: Parameters<typeof fs.lstat>[0], options?: { bigint?: boolean }) => {
      const stat = await original(filename, options);
      const base = path.basename(String(filename));
      if (base === 'first' || base === 'second') {
        const inode = 2n ** 54n + (base === 'second' ? 1n : 0n);
        stat.ino = options?.bigint ? inode : Number(inode);
      }
      return stat;
    }) as typeof fs.lstat);
    try {
      const snapshot = await measureLocalStorage(directory, []);
      expect(snapshot.uploads).toMatchObject({ files: 2, apparentBytes: 53, complete: true });
    } finally { spy.mockRestore(); }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
