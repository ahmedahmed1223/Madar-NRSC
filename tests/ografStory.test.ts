import { describe, expect, it } from 'vitest';
import { ografCueError, ografRevisionChanged } from '../src/shared/ografStory';
import { storyContentChanged, storyError } from '../src/shared/bulletins';
import { stampBulletinStory } from '../src/server/syncStampers';

const cue = { templateId: 'madar.person.v1', title: 'بلدية المدينة', subtitle: 'غزة', inMs: 1000, outMs: 3000 };
const story = { id: 's', type: 'VO', bulletinId: 'b', slug: 'لقطة', rank: 1, script: 'نص', status: 'APPROVED', clipMediaId: 'media1', clipSeconds: 5, ografCue: cue };
const bulletin = { id: 'b', editorId: 'editor', approvalSteps: [] };
describe('timed OGraf stories', () => {
  it('allows one builtin timed cue only inside a real source duration', () => {
    expect(ografCueError(cue, 5, true)).toBeNull();
    expect(ografCueError({ ...cue, templateId: 'https://elsewhere.test/template' }, 5, true)).toBeTruthy();
    expect(ografCueError({ ...cue, outMs: 5001 }, 5, true)).toBeTruthy();
    expect(ografCueError({ ...cue, inMs: 3000 }, 5, true)).toBeTruthy();
    expect(ografCueError({ ...cue, title: 'س\nطر' }, 5, true)).toBeTruthy();
    expect(ografCueError(cue, 5, false)).toBeTruthy();
    expect(storyError({ ...story, ografCue: { ...cue, file: 'ignored?' } }, undefined)).toBeTruthy();
  });
  it('requires the reviewer to reapprove media changes even with the same pinned Studio template', () => {
    const { ografCue: _legacy, ...fields } = story;
    const before = { ...fields, approvedOgraf: { candidateId: 'candidate', revision: 3 } };
    const reviewer = { user: { id: 'editor', fullName: 'مراجع' }, can: () => true } as any;
    const rankOnly = { ...before, rank: 2 };
    expect(ografRevisionChanged(before, rankOnly)).toBe(false);
    expect(ografRevisionChanged({ ...fields }, { ...fields, clipMediaId: 'without-pin' })).toBe(false);
    for (const patch of [{ clipMediaId: 'replacement' }, { clipSeconds: 7 }, { clipUrl: 'https://example.test/revision.mp4' }]) {
      const next = { ...before, ...patch };
      expect(ografRevisionChanged(before, next)).toBe(true);
      const stamped = stampBulletinStory(before, next, reviewer, bulletin);
      expect(stamped.approvedOgraf).toEqual(before.approvedOgraf);
      expect(stamped.status).toBe('READY');
      expect(stamped.approvals).toEqual([]);
    }
  });
  it('rejects approving a stale OGraf use but preserves it on an older editor metadata save', async () => {
    const { reconcileBulletinStory } = await import('../src/server/bulletinStoryVersions');
    const ref = { candidateId: 'x', revision: 1 };
    const { ografCue: _legacy, ...fields } = story;
    const base = { ...fields, status: 'READY', approvedOgraf: ref,
      approvedOgrafUsage: { mode: 'static' as const, values: [{ key: 'guest', text: 'ريم' }] } };
    const current = { ...base, approvedOgrafUsage: { mode: 'static' as const, values: [{ key: 'guest', text: 'سالم' }] } };
    expect(reconcileBulletinStory(base, current, { ...base, status: 'APPROVED' })).toBeNull();
    const { approvedOgrafUsage: _omitted, ...legacyEditor } = base;
    expect(reconcileBulletinStory(base, current, { ...legacyEditor, rank: 2 })?.data.approvedOgrafUsage)
      .toEqual(current.approvedOgrafUsage);
    const rebind = { ...legacyEditor, approvedOgraf: { candidateId: 'y', revision: 1 } };
    expect(reconcileBulletinStory(base, current, rebind)).toBeNull();
    expect(reconcileBulletinStory(base, base, rebind)?.data.approvedOgrafUsage).toBeNull();
    expect(ografRevisionChanged(base, { ...base, approvedOgrafUsage: {} as any })).toBe(true);
  });
  it('merges a template reference and its fields atomically in either save order', async () => {
    const { reconcileBulletinStory } = await import('../src/server/bulletinStoryVersions');
    const base = { approvedOgraf: { candidateId: 'A', revision: 1 }, approvedOgrafUsage: null };
    const rebind = { ...base, approvedOgraf: { candidateId: 'B', revision: 1 } };
    const filled = { ...base, approvedOgrafUsage: { mode: 'static', values: [{ key: 'guest', text: 'ريم' }] } };
    expect(reconcileBulletinStory(base, rebind, filled)).toBeNull();
    expect(reconcileBulletinStory(base, filled, rebind)).toBeNull();
    expect(reconcileBulletinStory(base, filled, { ...base, rank: 2 })?.data).toEqual({ ...filled, rank: 2 });
    expect(reconcileBulletinStory(base, filled, filled)?.data).toEqual(filled);
  });
  it('treats a timing correction or video replacement as a changed approved revision', () => {
    const revised = { ...story, ografCue: { ...cue, inMs: 1100 } };
    expect(storyContentChanged(story, revised)).toBe(true);
    expect(ografRevisionChanged(story, revised)).toBe(true);
    expect(ografRevisionChanged(story, { ...story, clipMediaId: 'media2' })).toBe(true);
    const rankOnly = { ...story, rank: 2 };
    expect(ografRevisionChanged(story, rankOnly)).toBe(false);
    const decision = stampBulletinStory(story, revised, { user: { id: 'editor', fullName: 'مراجع' }, can: () => true } as any, bulletin);
    expect(decision.status).toBe('READY');
    expect(decision.approvals).toEqual([]);
    expect(decision.approvedAt).toBeUndefined();
  });
});

import { approvedOgrafExportError, readOgrafMediaBytes } from '../src/shared/ografExport';
import { DEFAULT_APPROVAL_STEPS } from '../src/shared/bulletins';
import { buildOgrafArchive } from '../src/services/ografPackage';
import { syncPackage } from '../scripts/graphics-lab/package.mjs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';

describe('offline OGraf export', () => {
  const approved = { ...story, approvedById: 'e', approvedAt: '2026-12-19T00:00:00Z',
    approvals: DEFAULT_APPROVAL_STEPS.map(step => ({ stepId: step.id })) } as any;
  it('accepts only the exact version with all approvals and excludes floated or killed stories', () => {
    expect(approvedOgrafExportError(approved, bulletin, 3, 3)).toBeNull();
    expect(approvedOgrafExportError(approved, bulletin, 3, 2)).toBeTruthy();
    expect(approvedOgrafExportError({ ...approved, approvals: [] }, bulletin, 3, 3)).toBeTruthy();
    expect(approvedOgrafExportError({ ...approved, status: 'READY' }, bulletin, 3, 3)).toBeTruthy();
    expect(approvedOgrafExportError({ ...approved, floated: true }, bulletin, 3, 3)).toBeTruthy();
    expect(approvedOgrafExportError({ ...approved, clipMediaId: undefined, clipUrl: 'https://example.com/test.webm' }, bulletin, 3, 3)).toBeTruthy();
  });
  it('checks the entire byte count and refuses mismatched asset reads', async () => {
    expect(Array.from(await readOgrafMediaBytes(new Response(Uint8Array.of(1, 2, 3)), 3))).toEqual([1, 2, 3]);
    await expect(readOgrafMediaBytes(new Response(Uint8Array.of(1, 2)), 3)).rejects.toThrow();
    await expect(readOgrafMediaBytes(new Response(Uint8Array.of(1, 2, 3, 4)), 3)).rejects.toThrow();
  });
  it('reads the generated story archive with the same local player cache contract', async () => {
    const media = new Uint8Array(await readFile('scripts/graphics-lab/fixture/video.webm'));
    const blob = await buildOgrafArchive({ cue, revision: 7, sizeBytes: media.byteLength, mimeType: 'video/webm',
      mediaPath: '/api/v1/media/files/a', approvedAt: approved.approvedAt, approvedByName: 'مراجع' }, media);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const root = await mkdtemp(join(tmpdir(), 'madar-story-ograf-'));
    const source = join(root, 'source');
    try {
      await mkdir(source);
      for (const filename of ['package.json', 'video.webm']) {
        await writeFile(join(source, filename), await zip.file(filename)!.async('uint8array'));
      }
      const installed = await syncPackage(source, join(root, 'cache'));
      expect(installed.revision).toBe(7);
      expect(installed.templateId).toBe(cue.templateId);
      expect(installed.cues[0].title).toBe(cue.title);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
