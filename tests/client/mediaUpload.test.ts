import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/services/http';
import { canCorrectUploadFolder, mediaUploadFolder, uploadDestinationFile, uploadMediaFile } from '../../src/services/mediaUpload';

afterEach(() => vi.unstubAllGlobals());

it('keeps one upload identity across equivalent folder spellings and recovers a lost receipt without a second send', async () => {
  const file = new File(['abc'], 'sample.png', { type: 'image/png' });
  const destination = { id: 'team', binding: 'v1', folder: 'للرفع/صور' };
  const completed = { id: 'upl-1', url: '/api/v1/media/files/upl-1', originalName: file.name, mimeType: file.type, sizeBytes: file.size };
  const calls: string[] = [];
  vi.stubGlobal('sessionStorage', undefined);
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    calls.push((init.method ?? 'GET') + ' ' + request);
    if (request.endsWith('/resumable')) {
      expect(JSON.parse(String(init.body)).destination).toEqual(destination);
      return Response.json({ data: { id: completed.id, offset: file.size, chunkBytes: 4096 } });
    }
    if (request.endsWith('/complete')) throw new TypeError('lost receipt');
    return Response.json({ data: { id: completed.id, offset: file.size, chunkBytes: 4096, completed } });
  });
  const send = (folder: string) => uploadDestinationFile(file, { ...destination, folder }, 'user', new AbortController().signal, vi.fn(), true);
  await expect(send('/للرفع/صور')).rejects.toThrow();
  await expect(send('للرفع/صور/')).resolves.toEqual(completed);
  expect(calls).toEqual(['POST /api/v1/media/resumable', 'POST /api/v1/media/resumable/upl-1/complete', 'GET /api/v1/media/resumable/upl-1']);
});

it('does not allocate a new upload on a missing completion receipt after reopening the picker', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => saved.set(key, value),
    getItem: (key: string) => saved.get(key),
    removeItem: (key: string) => saved.delete(key),
  });
  let attempts = 0;
  const send = () => uploadDestinationFile(new File(['x'], 'sample.png', { type: 'image/png', lastModified: 1 }),
    { id: 'team', folder: 'للرفع' }, 'user', new AbortController().signal, vi.fn(), 'catalog');
  vi.stubGlobal('fetch', async (request: string) => {
    if (request.endsWith('/resumable')) {
      attempts++;
      return Response.json({ data: { id: 'upl-1', offset: 1, chunkBytes: 4096 } });
    }
    if (request.endsWith('/complete')) throw new TypeError('lost receipt');
    expect(request).toBe('/api/v1/media/resumable/upl-1');
    return Response.json({ error: 'unavailable' }, { status: 404 });
  });
  await expect(send()).rejects.toThrow();
  await expect(send()).rejects.toThrow('راجع مجلد الوجهة');
  expect(attempts).toBe(1);
});

it('restarts an expired stage when the file never reached completion', async () => {
  const file = new File(['x'], 'sample.png', { type: 'image/png' });
  vi.stubGlobal('sessionStorage', undefined);
  const send = () => uploadDestinationFile(file, { id: 'team', folder: 'للرفع' }, 'user', new AbortController().signal, vi.fn(), true);
  let stages = 0;
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    if (request.endsWith('/resumable')) return Response.json({ data: { id: 'upl-' + ++stages, offset: 0, chunkBytes: 4096 } });
    if (init.method === 'PUT') {
      if (stages === 1) throw new TypeError('connection dropped during upload');
      return Response.json({ data: { offset: 1 } });
    }
    if (request.endsWith('/complete')) return Response.json({ data: { id: 'upl-2' } });
    return Response.json({ error: 'expired' }, { status: 404 });
  });
  await expect(send()).rejects.toThrow();
  await expect(send()).resolves.toEqual({ id: 'upl-2' });
  expect(stages).toBe(2);
});

it('validates the intended subfolder before starting a transfer and allows only explicit storage refusals to unlock it', async () => {
  expect(mediaUploadFolder('/للرفع/')).toBe('للرفع');
  expect(mediaUploadFolder('/')).toBe('');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const file = new File(['x'], 'sample.png', { type: 'image/png' });
  for (const folder of ['//', '//قسم', 'أ//ب', '/أ/../ب/', './قسم', 'قسم//', 'أ:ب', 'أ\\ب']) {
    await expect(uploadDestinationFile(file, { id: 'team', folder }, 'user', new AbortController().signal, vi.fn(), true))
      .rejects.toMatchObject({ code: 'UPLOAD_FOLDER_INVALID' });
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(canCorrectUploadFolder(new ApiError(403, 'folder', 'STORAGE_FOLDER_WRITE_DENIED'))).toBe(true);
  expect(canCorrectUploadFolder(new ApiError(409, 'folder', 'STORAGE_FOLDER_PREPARE_FAILED'))).toBe(true);
  expect(canCorrectUploadFolder(new ApiError(403, 'general'))).toBe(false);
  expect(canCorrectUploadFolder(new ApiError(504, 'unknown'))).toBe(false);
  expect(canCorrectUploadFolder(new TypeError('connection lost'))).toBe(false);
});

it('does not reuse a rejected Dropbox root upload after choosing an editable folder or another account', async () => {
  const file = new File(['abc'], 'sample.png', { type: 'image/png' });
  const started: unknown[] = [];
  const resumed: string[] = [];
  vi.stubGlobal('sessionStorage', undefined);
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    if (request.endsWith('/complete')) return Response.json({ error: 'denied' }, { status: 403 });
    if (init.method === 'POST') started.push(JSON.parse(String(init.body)).destination);
    else resumed.push(request);
    return Response.json({ data: { id: 'upl-' + started.length, offset: file.size, chunkBytes: 4096 } });
  });
  const root = { id: 'dropbox-a', folder: '', binding: 'a' };
  const folder = { ...root, folder: 'Video' };
  const other = { ...folder, id: 'dropbox-b', binding: 'b' };
  for (const target of [root, root, folder, other]) {
    await expect(uploadDestinationFile(file, target, 'user', new AbortController().signal, vi.fn(), 'catalog')).rejects.toThrow('denied');
  }
  expect(started).toEqual([root, folder, other]);
  expect(resumed).toEqual(['/api/v1/media/resumable/upl-1']);
});

it('reports measured byte progress and finishes only after the authenticated upload response', async () => {
  const xhr = {
    open: vi.fn(), withCredentials: false, setRequestHeader: vi.fn(), send: vi.fn(),
    upload: { onprogress: null as ((event: Partial<ProgressEvent>) => void) | null },
    onload: null as (() => void) | null, status: 201, responseText: '{"data":{"id":"file"}}',
  };
  vi.stubGlobal('XMLHttpRequest', class { constructor() { return xhr; } });
  const progress = vi.fn();
  const file = new File(['abc'], 'sample.png', { type: 'image/png' });
  const { promise } = uploadMediaFile(file, progress);
  expect(xhr.open).toHaveBeenCalledWith('POST', '/api/v1/media/upload');
  expect(xhr.withCredentials).toBe(true);
  expect(xhr.setRequestHeader).toHaveBeenCalledWith('X-NRCS-Client', 'web');
  expect(xhr.send).toHaveBeenCalledWith(file);
  xhr.upload.onprogress?.({ lengthComputable: false, loaded: 1, total: 3 });
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 0, total: 0 });
  expect(progress).not.toHaveBeenCalled();
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 199, total: 200 });
  expect(progress).toHaveBeenLastCalledWith(99);
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 200, total: 200 });
  expect(progress).toHaveBeenLastCalledWith(100);
  xhr.onload?.();
  await expect(promise).resolves.toEqual({ id: 'file' });
});

it('resumes at the server offset when a chunk committed before its response was lost', async () => {
  const chunkBytes = 2 * 1024 * 1024;
  const file = new File([new Uint8Array(chunkBytes * 4)], 'sample.mp4', { type: 'video/mp4' });
  const id = 'upl-fixture';
  let committed = 0;
  const offsets: number[] = [];
  const out = { id, url: `/api/v1/media/files/${id}`, sizeBytes: file.size, mimeType: file.type, originalName: file.name };
  const responder = vi.fn(async (request: string, init: RequestInit) => {
    if (request.endsWith('/complete')) return Response.json({ data: out });
    if (init.method === 'PUT') {
      const headers = new Headers(init.headers);
      const offset = Number(headers.get('X-Upload-Offset'));
      expect(headers.get('X-Upload-Sha256')).toMatch(/^[0-9a-f]{64}$/);
      offsets.push(offset);
      committed = offset + (init.body as ArrayBuffer).byteLength;
      if (offset === 0) throw new TypeError('connection reset');
      return Response.json({ data: { offset: committed } });
    }
    return Response.json({ data: { id, offset: committed, chunkBytes } });
  });
  vi.stubGlobal('fetch', responder);
  await expect(uploadMediaFile(file).promise).rejects.toThrow('آخر جزء مؤكّد');
  const progress = vi.fn();
  await expect(uploadMediaFile(file, progress).promise).resolves.toEqual(out);
  expect(offsets).toEqual([0, chunkBytes, chunkBytes * 2, chunkBytes * 3]);
  expect(progress).toHaveBeenNthCalledWith(1, 25);
  expect(progress).toHaveBeenLastCalledWith(100);
  expect(responder.mock.calls.filter(([, init]) => init.method === 'POST' && !init.signal?.aborted)).toHaveLength(2);
});
