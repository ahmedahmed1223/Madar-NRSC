import { afterEach, expect, it, vi } from 'vitest';
import { uploadQueuedMedia } from '../../src/services/mediaUpload';

afterEach(() => vi.unstubAllGlobals());

it('uses the same durable identity and owner when reopening after an upload acknowledgement was lost', async () => {
  const args = { queueId: '37b6293e-beb0-4574-be33-336ab7e4e3af', userId: 'reporter', dbId: 'fixture-db' };
  const id = 'upl-stable';
  const final = { id, url: '/api/v1/media/files/' + id, mimeType: 'audio/mpeg', sizeBytes: 4, originalName: 'audio.mp3' };
  const saved = { data: { id, offset: 4, chunkBytes: 4, completed: final } };
  const controller = new AbortController();
  let finalSent = false;
  let starts = 0;
  let writes = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('X-Madar-Upload-Owner')).toBe('reporter');
    expect(new Headers(init.headers).get('X-Madar-Upload-Database')).toBe('fixture-db');
    if (url.endsWith('/complete')) {
      finalSent = true;
      throw new TypeError('lost acknowledgement');
    }
    if (init.method === 'PUT') {
      writes++;
      return Response.json({ data: { offset: 4 } });
    }
    starts++;
    expect(JSON.parse(String(init.body))).toMatchObject({ clientUploadId: args.queueId, name: final.originalName, size: 4 });
    return Response.json(finalSent ? saved : { data: { id, offset: 0, chunkBytes: 4 } });
  }));
  const file = () => new File(['data'], final.originalName, { type: final.mimeType });
  await expect(uploadQueuedMedia(file(), args, controller.signal)).rejects.toThrow('lost acknowledgement');
  await expect(uploadQueuedMedia(file(), args, controller.signal)).resolves.toEqual(final);
  expect(starts).toBe(2);
  expect(writes).toBe(1);
});
