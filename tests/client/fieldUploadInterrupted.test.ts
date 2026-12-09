import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { uploadQueuedMedia } from '../../src/services/mediaUpload';

afterEach(() => vi.unstubAllGlobals());

it('starts with the acknowledged offset after reopening, hashes each resent chunk, and returns the same receipt', async () => {
  const scope = { queueId: '37b6293e-beb0-4574-be33-336ab7e4e3af', userId: 'field reporter', dbId: 'db/one' };
  const id = 'upl-scoped-test';
  const receipt = {
    id, url: '/api/v1/media/files/' + id, mimeType: 'audio/mpeg', sizeBytes: 10, originalName: 'field.mp3',
  };
  const uploads: { offset: number; body: string }[] = [];
  let offset = 0;
  let opened = 0;
  let finished = false;
  let interrupted = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.get('X-Madar-Upload-Owner')).toBe('field%20reporter');
    expect(headers.get('X-Madar-Upload-Database')).toBe('db%2Fone');
    if (url.endsWith('/complete')) {
      finished = true;
      return Response.json({ data: receipt });
    }
    if (init.method === 'PUT') {
      const body = Buffer.from(init.body as ArrayBuffer);
      expect(headers.get('X-Upload-Offset')).toBe(String(offset));
      expect(headers.get('X-Upload-Sha256')).toBe(createHash('sha256').update(body).digest('hex'));
      uploads.push({ offset, body: body.toString() });
      if (offset === 4 && !interrupted) {
        interrupted = true;
        throw new TypeError('connection interrupted before acknowledgment');
      }
      offset += body.length;
      return Response.json({ data: { offset } });
    }
    expect(init.method).toBe('POST');
    opened++;
    expect(JSON.parse(String(init.body))).toMatchObject({
      clientUploadId: scope.queueId, name: receipt.originalName, size: receipt.sizeBytes,
    });
    return Response.json({ data: { id, offset, chunkBytes: 4, ...(finished ? { completed: receipt } : {}) } });
  }));

  const reopen = () => uploadQueuedMedia(new File(['abcdefghij'], receipt.originalName, { type: receipt.mimeType }),
    scope, new AbortController().signal);
  await expect(reopen()).rejects.toThrow('connection interrupted before acknowledgment');
  await expect(reopen()).resolves.toEqual(receipt);
  await expect(reopen()).resolves.toEqual(receipt);
  expect(opened).toBe(3);
  expect(uploads).toEqual([
    { offset: 0, body: 'abcd' }, { offset: 4, body: 'efgh' },
    { offset: 4, body: 'efgh' }, { offset: 8, body: 'ij' },
  ]);
});
