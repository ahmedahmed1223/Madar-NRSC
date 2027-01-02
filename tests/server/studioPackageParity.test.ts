import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadOgrafInstaller, ografPackage, previousOgrafPackage, studioInstaller as repackage } from '../../src/server/ografInstaller';
import { previousStudioVersion, studioArchives, studioInstaller, studioRelease, studioVersion } from '../../src/shared/studioRelease';

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), open: vi.fn(),
}));
afterEach(() => { vi.restoreAllMocks(); });

const catalog = readFileSync('tools/studio-installer/catalogs/10.11.1.json');
const approved = JSON.parse(catalog.toString('utf8'));
const base = 'https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v';
const archiveNames = {
  Playout: 'MadarPlayout-Windows-x64.zip',
  Graphics: 'MadarGraphics-OGraf-Windows-x64.zip',
  Prompter: 'MadarPrompter-Portable.zip',
};
it('matches all three web links and graphics integrity to the exact reviewed Windows catalog', () => {
  expect(createHash('sha256').update(catalog).digest('hex')).toBe('a61f021e6e4e75e6ebaa19b2ae6df98db043c54aaaf3c5650df1cfb25ba538f8');
  expect(studioVersion).toBe('10.11.1');
  expect(studioRelease).toBe(base + studioVersion + '/');
  expect(studioInstaller).toBe(studioRelease + 'MadarStudioSetup-Windows-x64.exe');
  expect(approved.packages).toHaveLength(3);
  for (const [app, file] of Object.entries(archiveNames)) {
    const entry = approved.packages.find(row => row.app === app);
    expect(entry).toMatchObject({ app, version: studioVersion, serverBaseline: studioVersion, release: 'v' + studioVersion, url: studioRelease + file });
    expect(studioArchives[app]).toEqual(entry);
    if (app === 'Graphics') expect(ografPackage).toEqual({ filename: file, digest: entry.sha256, size: entry.size });
  }
});

it('keeps the independently pinned previous graphics archive available for recovery', () => {
  const setup = readFileSync('tools/studio-installer/Install.cs', 'utf8');
  const version = /const string Version\s*=\s*"([^"]+)"/.exec(setup);
  const graphics = /new Package\("Graphics",\s*"([^"]+)",\s*"([a-f0-9]{64})",\s*(\d+),/.exec(setup);
  expect(version?.[1]).toBe(previousStudioVersion);
  expect(graphics).not.toBeNull();
  expect(previousOgrafPackage).toEqual({ filename: graphics![1], digest: graphics![2], size: Number(graphics![3]) });
});

it.each([404, 410, 403, 500, 200])('only tries the previous pinned URL for missing assets (HTTP %i)', async status => {
  vi.mocked(open).mockRejectedValueOnce(Object.assign(Error('missing'), { code: 'ENOENT' }));
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('invalid', { status }))
    .mockResolvedValue(new Response('unavailable', { status: 404 }));
  const app = express().get('/installer', downloadOgrafInstaller('https://studio.example.org'));
  await request(app).get('/installer').expect(503);
  const urls = [studioArchives.Graphics.url];
  if (status === 404 || status === 410) urls.push(base + previousStudioVersion + '/' + archiveNames.Graphics);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(urls);
});

it('rejects an unrecognized mirror or digest without a downgrade', async () => {
  const close = vi.fn();
  vi.mocked(open).mockResolvedValueOnce({ stat: async () => ({ size: 14 }), close } as unknown as Awaited<ReturnType<typeof open>>);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network'));
  const app = express().get('/installer', downloadOgrafInstaller('https://studio.example.org'));
  await request(app).get('/installer').expect(503);
  expect(close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  await expect(repackage(Buffer.from('unsigned'), 'https://studio.example.org')).rejects.toThrow('integrity');
});
