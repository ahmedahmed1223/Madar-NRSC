import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { receiveStagedUpload, UploadError } from '../../src/server/uploads';
import type { UploadRecord } from '../../src/server/db';
import { logger } from '../../src/server/logger';
import * as ids from '../../src/shared/ids';
import { mp4Fixture } from '../uploadFixtures';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'madar-video-stage-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { force: true, recursive: true }); });

const video = mp4Fixture('test graphics');
function delivery(rejectStorage = false) {
  const input = Object.assign(new PassThrough(), { headers: { 'content-type': 'video/mp4' } });
  const commit = vi.fn(async (record: UploadRecord, file: string) => {
    expect(readFileSync(file)).toEqual(video);
    if (rejectStorage) throw new UploadError(503, 'unavailable');
    return record;
  });
  const pending = receiveStagedUpload(input, root, 1024, 'editor', {
    prefix: 'upl', insert: vi.fn(), persistence: { stagingDirectory: root, commit },
  });
  return { input, commit, pending };
}

it.each(['success', 'refusal', 'empty'] as const)('cleans temporary graphics at delivery completion (%s)', async (mode) => {
  const { input, commit, pending } = delivery(mode === 'refusal');
  input.end(mode === 'empty' ? undefined : video);
  if (mode === 'success') await expect(pending).resolves.toMatchObject({ sizeBytes: video.length });
  else await expect(pending).rejects.toMatchObject({ status: mode === 'refusal' ? 503 : 400 });
  expect(commit).toHaveBeenCalledTimes(mode === 'empty' ? 0 : 1);
  expect(readdirSync(root)).toEqual([]);
});

it.each(['abort', 'source error', 'early close', 'too large'] as const)('discards only staged video before returning on %s', async (mode) => {
  const { input, commit, pending } = delivery();
  input.write(video.subarray(0, 10));
  await vi.waitFor(() => expect(readdirSync(root)).toHaveLength(1));
  const rejection = expect(pending).rejects.toMatchObject({ status: mode === 'source error' ? 502 : mode === 'too large' ? 413 : 400 });
  if (mode === 'abort') input.emit('aborted');
  if (mode === 'source error') input.destroy(new Error('interrupted'));
  if (mode === 'early close') input.destroy();
  if (mode === 'too large') input.end(Buffer.alloc(1024));
  await rejection;
  expect(commit).not.toHaveBeenCalled();
  expect(readdirSync(root)).toEqual([]);
}, 3000);

it('cleans up even when cancelled before the temporary file opens', async () => {
  const { input, pending } = delivery();
  input.emit('aborted');
  await expect(pending).rejects.toMatchObject({ status: 400 });
  expect(readdirSync(root)).toEqual([]);
});

it('keeps the existing file if exclusive open fails', async () => {
  const id = 'upl-m33abcde-123456781234';
  const file = join(root, id + '.mp4.part');
  writeFileSync(file, 'in progress');
  vi.spyOn(ids, 'newId').mockReturnValueOnce(id);
  const failure = vi.spyOn(logger, 'error').mockImplementation(() => {});
  const { input, pending } = delivery();
  input.end(video);
  await expect(pending).rejects.toMatchObject({ status: 500 });
  expect(failure).toHaveBeenCalledOnce();
  expect(readFileSync(file, 'utf8')).toBe('in progress');
});
