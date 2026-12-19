import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, copyFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('Madar Impeccable project cache', () => {
  it('uses the pinned workspace engine if home cannot store the cache, while respecting an explicit cache path', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'madar-impeccable-launcher-'));
    try {
      const directory = join(workspace, '.claude', 'skills', 'impeccable', 'scripts');
      await mkdir(directory, { recursive: true });
      const launcher = join(directory, 'impeccable');
      await copyFile('.claude/skills/impeccable/scripts/impeccable', launcher);
      await writeFile(join(workspace, 'PRODUCT.md'), '# Madar\n');
      const home = join(workspace, 'blocked-home');
      await writeFile(home, '');
      const cache = join(workspace, '.impeccable-runtime', 'bin', '0.0.1');
      await mkdir(cache, { recursive: true });
      const engine = '#!/bin/sh\nprintf "impeccable-engine 0.0.1 %s\\n" "$1"\n';
      const pin = createHash('sha256').update(engine).digest('hex');
      await writeFile(join(directory, 'VERSION'), '0.0.1\n');
      await writeFile(join(directory, 'engine-checksums.txt'), '0.0.1 impeccable-linux-x64 ' + pin + '\n');
      await writeFile(join(cache, 'impeccable'), engine, { mode: 0o700 });
      const env = { PATH: '/usr/bin:/bin', HOME: home };
      const result = spawnSync('sh', [launcher, 'context'], { env, encoding: 'utf8', timeout: 5000 });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('impeccable-engine 0.0.1 context');
      const explicit = spawnSync('sh', [launcher, 'context'], { env: { ...env, IMPECCABLE_HOME: home }, encoding: 'utf8', timeout: 5000 });
      expect(explicit.status).toBe(127);
      expect(explicit.stderr).toContain('cannot create cache directory');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
