import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { activeCaption, loadCachedPackage, syncPackage } from '../../scripts/graphics-lab/package.mjs';

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
const video = Buffer.from('fixture video bytes');

function manifest(revision = 1, title = 'محطة الاختبار') {
  return {
    schemaVersion: 1,
    revision,
    video: { sha256: createHash('sha256').update(video).digest('hex'), bytes: video.length },
    cues: [{ inMs: 1000, outMs: 2500, title, subtitle: 'معاينة فقط' }],
  };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'madar-package-test-'));
  folders.push(root);
  const source = await mkdir(join(root, 'source'), { recursive: true });
  if (!source) throw new Error('fixture not created');
  const cache = join(root, 'cache');
  await writeFile(join(source, 'video.webm'), video);
  const update = (value: unknown) => writeFile(join(source, 'package.json'), JSON.stringify(value));
  await update(manifest());
  return { source, cache, update };
}

describe('isolated broadcast package', () => {
  it('uses a half-open caption interval and resolves seeks against media time', () => {
    const cues = manifest().cues;
    expect([0, 999, 1000, 2499, 2500, 1200, 999].map(time =>
      activeCaption(cues, time)?.title ?? null,
    )).toEqual([null, null, 'محطة الاختبار', 'محطة الاختبار', null, 'محطة الاختبار', null]);
  });

  it('survives source loss and keeps the selected revision intact after a correction', async () => {
    const { source, cache, update } = await fixture();
    expect((await syncPackage(source, cache))?.revision).toBe(1);
    await update(manifest(2, 'تصحيح الاسم'));
    expect((await syncPackage(source, cache))?.revision).toBe(2);
    await rm(source, { recursive: true });
    await expect(syncPackage(source, cache)).rejects.toThrow();
    expect((await loadCachedPackage(cache))?.cues[0].title).toBe('تصحيح الاسم');
    expect((await loadCachedPackage(cache, 1))?.cues[0].title).toBe('محطة الاختبار');
    expect(await readFile(join(cache, '1', 'video.webm'))).toEqual(video);
  });

  it('stores explicit MP4 next to legacy WebM and keeps its format after source loss', async () => {
    const { source, cache, update } = await fixture();
    await syncPackage(source, cache);
    const next = manifest(2);
    await writeFile(join(source, 'video.mp4'), video);
    await update({ ...next, video: { ...next.video, mimeType: 'video/mp4' } });
    expect((await syncPackage(source, cache)).video).toEqual({ ...next.video, mimeType: 'video/mp4' });
    await rm(source, { recursive: true });
    expect((await loadCachedPackage(cache))?.video.mimeType).toBe('video/mp4');
    expect(await readFile(join(cache, '2', 'video.mp4'))).toEqual(video);
    expect(await readFile(join(cache, '1', 'video.webm'))).toEqual(video);
  });

  it('never promotes corrupt, overlapping, stale or conflicting revisions', async () => {
    const { source, cache, update } = await fixture();
    await syncPackage(source, cache);
    await update(manifest(2));
    await writeFile(join(source, 'video.webm'), Buffer.from('incorrect fixture'));
    await expect(syncPackage(source, cache)).rejects.toThrow(/integrity/);
    await writeFile(join(source, 'video.webm'), video);
    await update({ ...manifest(2), cues: [manifest().cues[0], { ...manifest().cues[0], inMs: 2000 }] });
    await expect(syncPackage(source, cache)).rejects.toThrow(/cue/);
    await update(manifest(1, 'تعديل بدون إصدار جديد'));
    await expect(syncPackage(source, cache)).rejects.toThrow(/conflict/);
    expect(await loadCachedPackage(cache)).toEqual(manifest());
    await update(manifest(3));
    await syncPackage(source, cache);
    await update(manifest(2));
    await expect(syncPackage(source, cache)).rejects.toThrow(/stale/);
    expect((await loadCachedPackage(cache))?.revision).toBe(3);
  });
});

describe('Madar default OGraf templates', () => {
  it('pins a known template in a complete revision without executing source-package code', async () => {
    const { source, cache, update } = await fixture();
    await update({ ...manifest(), templateId: 'madar.person.v1' });
    expect((await syncPackage(source, cache))?.templateId).toBe('madar.person.v1');

    await update({ ...manifest(), templateId: 'madar.place.v1' });
    await expect(syncPackage(source, cache)).rejects.toThrow(/conflict/);
    await update({ ...manifest(2), templateId: 'https://outside.invalid/module.mjs' });
    await expect(syncPackage(source, cache)).rejects.toThrow(/template/);
    expect((await loadCachedPackage(cache))?.templateId).toBe('madar.person.v1');
  });
});

it('allows an editorial notice template as a separate package choice', async () => {
  const { source, cache, update } = await fixture();
  await update({ ...manifest(), templateId: 'madar.notice.v1' });
  expect((await syncPackage(source, cache))?.templateId).toBe('madar.notice.v1');
});
