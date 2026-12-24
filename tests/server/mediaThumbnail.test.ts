import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { thumbnailFromBuffer, thumbnailFromFile, thumbnailFromResponse, thumbnailInputLimit } from '../../src/server/mediaThumbnail';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
const hasPoppler = spawnSync('pdftoppm', ['-v'], { windowsHide: true }).status === 0;
const sample = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', ...args, 'pipe:1'], { windowsHide: true });
const picture = (color: string) => sample(['color=' + color + ':s=128x72', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe']);

it('rejects an unsupported source, an oversized stream and an over-budget thumbnail input', async () => {
  expect(await thumbnailFromBuffer(Buffer.from('bad'), 'text/html')).toBeNull();
  expect(await thumbnailFromBuffer(Buffer.alloc(thumbnailInputLimit + 1), 'image/jpeg')).toBeNull();
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); } });
  expect(await thumbnailFromResponse(new Response(body))).toBeNull();
});

it.runIf(hasFfmpeg)('renders a frame, a waveform and a photo with actual decoders, invalidating replaced files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'madar-thumb-'));
  try {
    const file = path.join(dir, 'photo.png');
    writeFileSync(file, picture('red'));
    const [first, second] = await Promise.all([thumbnailFromFile(file, 'image/png'), thumbnailFromFile(file, 'image/png')]);
    expect(first?.readUInt16BE()).toBe(0xffd8);
    expect(second).toBe(first);
    expect(await thumbnailFromFile(file, 'image/png')).toBe(first);
    writeFileSync(file, picture('white'));
    expect(await thumbnailFromFile(file, 'image/png')).not.toEqual(first);
    const audio = sample(['anullsrc=channel_layout=mono:sample_rate=8000', '-t', '1', '-f', 'wav']);
    expect((await thumbnailFromBuffer(audio, 'audio/wav'))?.readUInt16BE()).toBe(0xffd8);
    const video = sample(['color=green:s=128x72', '-t', '0.2', '-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']);
    const clip = path.join(dir, 'clip.mp4');
    writeFileSync(clip, video);
    expect((await thumbnailFromFile(clip, 'video/mp4'))?.readUInt16BE()).toBe(0xffd8);
    expect(await thumbnailFromBuffer(Buffer.from('invalid'), 'image/png')).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.runIf(hasPoppler)('renders the first page of a PDF as JPEG', async () => {
  const pdf = Buffer.from([
    '%PDF-1.4', '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >> endobj',
    'trailer << /Root 1 0 R /Size 4 >>', '%%EOF',
  ].join('\n'));
  expect((await thumbnailFromBuffer(pdf, 'application/pdf'))?.readUInt16BE()).toBe(0xffd8);
});

it('always checks access before serving a preview, including after warming the cache', async () => {
  const server = await createTestServer();
  try {
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const file = hasFfmpeg ? picture('red') : Buffer.from('89504e470d0a1a0a00000000', 'hex');
    const upload = await agent.post('/api/v1/media/upload').set('X-NRCS-Client', 'web').set('X-File-Name', 'photo.png')
      .type('image/png').send(file).expect(201);
    const { id, url } = upload.body.data;
    const endpoint = url + '/thumbnail';
    const result = await agent.get(endpoint).expect(hasFfmpeg ? 200 : 204);
    expect(result.headers['cache-control']).toContain('no-store');
    if (hasFfmpeg) expect(result.headers['content-type']).toBe('image/jpeg');
    await request(server.app).get(endpoint).expect(401);
    const employee = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
    server.db.writeRow('users', employee.id, { ...employee.d, customPermissions: ['!media.view'] }, employee.p, null);
    const other = await loginAgent(server.app, employee.d.email);
    await other.get(endpoint).expect(403);
    const audit = server.db.listCollection('auditLogs').filter(row => row.d.targetId === id && row.d.actionType === 'STORAGE_FILE_DOWNLOAD');
    expect(audit).toHaveLength(0);
    server.db.writeRow('media', 'test-thumb', { id: 'test-thumb', url, mediaType: 'IMAGE', deletedAt: new Date().toISOString() }, 0, null);
    await agent.get(endpoint).expect(404);
  } finally {
    server.close();
  }
});
