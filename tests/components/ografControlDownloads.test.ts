import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { OgrafControlDownloads } from '../../src/components/bulletins/OgrafControlDownloads';
import { controlProgramPath, controlRundownFile, controlWindowsFile, issueControlCode } from '../../src/services/ografControlDownloads';
import type { Bulletin, BulletinStory } from '../../src/shared/bulletins';

afterEach(() => vi.unstubAllGlobals());

it('offers a Windows download and enables the controller file only for signed visible graphics', () => {
  const bulletin = { id: 'bul', approvalSteps: [{ id: 'sign', kind: 'CHIEF' }] } as Bulletin;
  const story = { id: 'a', approvals: [{ stepId: 'sign' }], approvedById: 'editor', approvedAt: '2026-01-01',
    status: 'APPROVED', approvedOgraf: { candidateId: 'candidate', revision: 1 } } as BulletinStory;
  const html = (extra: Partial<BulletinStory>) => renderToStaticMarkup(React.createElement(OgrafControlDownloads,
    { bulletin, stories: [{ ...story, ...extra }] }));
  expect(html({})).toContain('برنامج الكنترول لويندوز');
  expect(html({})).toContain('تنزيل ملف الكنترول');
  expect(html({})).toContain('إنشاء رمز للكنترول');
  expect(html({})).not.toContain(' disabled=');
  for (const extra of [{ floated: true }, { approvedOgraf: null }, { approvals: [] }, { killed: true }]) {
    expect(html(extra)).toContain(' disabled=');
    expect(html(extra)).toContain('يتاح الملف عند اعتماد قصة');
  }
});

it('requests a handoff only for the selected HTTPS snapshot and puts the code in a fragment', async () => {
  const signal = new AbortController().signal;
  const selection = { bulletinId: 'bul', version: 3, stories: [{ id: 's', version: 4 }] };
  const snapshot = 'a'.repeat(64);
  const token = '8'.repeat(64);
  const data = { schemaVersion: 1, purpose: 'REHEARSAL_ONLY', bulletinId: 'bul', version: 3, snapshot,
    designs: [{ format: 'madar-template-v1' }], rundown: [{ storyId: 's', version: 4, cues: [{}] }] };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data })).mockResolvedValueOnce(Response.json({
    token, expiresAt: new Date(Date.now() + 90_000).toISOString(),
  }));
  vi.stubGlobal('window', { location: new URL('http://desk.example.test') });
  vi.stubGlobal('fetch', fetch);
  await expect(issueControlCode(selection, signal)).rejects.toThrow('HTTPS');
  expect(fetch).not.toHaveBeenCalled();
  vi.stubGlobal('window', { location: new URL('https://desk.example.test/bulletins/bul') });
  const result = await issueControlCode(selection, signal);
  expect(result.code).toBe('https://desk.example.test/#madar-graphics=' + token);
  expect(fetch).toHaveBeenLastCalledWith('/api/v1/bulletins/bul/ograf-handoff', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ version: 3, snapshot }), credentials: 'same-origin', redirect: 'error',
  }));
  fetch.mockResolvedValueOnce(Response.json({ data })).mockResolvedValueOnce(Response.json({
    token, expiresAt: new Date(Date.now() + 90_000).toISOString(),
  }));
  expect((await issueControlCode(selection, signal, true)).code).toBe('https://desk.example.test/#madar-graphics-follow=' + token);
  expect(fetch).toHaveBeenLastCalledWith('/api/v1/bulletins/bul/ograf-handoff', expect.objectContaining({
    body: JSON.stringify({ version: 3, snapshot, follow: true }),
  }));
});

it('downloads the raw authorized data and rejects stale stories or non-native designs', async () => {
  const signal = new AbortController().signal;
  const selection = { bulletinId: 'bul', version: 3, stories: [{ id: 's', version: 4 }] };
  const data = { schemaVersion: 1, purpose: 'REHEARSAL_ONLY', bulletinId: 'bul', version: 3,
    designs: [{ format: 'madar-template-v1', document: { schemaVersion: 1 } }], rundown: [{ storyId: 's', version: 4, cues: [{}] }] };
  const fetch = vi.fn(async () => Response.json({ data }));
  vi.stubGlobal('fetch', fetch);
  const file = await controlRundownFile(selection, signal);
  expect(fetch).toHaveBeenCalledWith('/api/v1/bulletins/bul/ograf-rundown?version=3&includeDocuments=1',
    expect.objectContaining({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' }));
  expect(JSON.parse(await file.text())).toEqual(data);
  await expect(controlRundownFile({ ...selection, stories: [{ id: 's', version: 1 }] }, signal)).rejects.toThrow('حدّث النشرة');
  data.designs[0].format = 'ograf';
  await expect(controlRundownFile(selection, signal)).rejects.toThrow('حدّث النشرة');
});

it('never saves a missing program, an HTML application fallback or unrecognized bytes as a Windows program', async () => {
  const signal = new AbortController().signal;
  const bytes = new Uint8Array(100);
  bytes.set([77, 90]);
  bytes[60] = 80;
  bytes.set([80, 69, 0, 0], 80);
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 404 }))
    .mockResolvedValueOnce(new Response('<html>مدار</html>', { headers: { 'content-type': 'text/html' } }))
    .mockResolvedValueOnce(new Response(new Uint8Array(100)))
    .mockResolvedValueOnce(new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  for (let i = 0; i < 3; i++) await expect(controlWindowsFile(signal)).rejects.toThrow('غير متاح');
  expect((await controlWindowsFile(signal)).size).toBe(100);
  expect(fetch).toHaveBeenCalledWith(controlProgramPath, expect.objectContaining({ redirect: 'error' }));
});
