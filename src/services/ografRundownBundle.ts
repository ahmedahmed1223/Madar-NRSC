import type { BulletinStory } from '../shared/bulletins';
import type { ApprovedOgrafReference } from '../shared/ografStory';
import { ografInstancesSchema, ografTimingError } from '../shared/ografInstances';
import { boundStaticOgrafSchema, ografEditorialUsageSchema } from '../shared/ografEditorialFields';
import { streamApiResponse } from './http';
import { approvedGraphicsPackageUrl } from './graphicsStudioDraftsApi';

const maxBytes = 96 * 1024 * 1024;
const missing = 'تعذّر التحقق من إصدار أحد القوالب أو صلاحية تنزيله. حدّث النشرة وأعد المحاولة.';
const tooLarge = 'تجاوزت حزمة التصاميم ٩٦ ميغابايت. نزّل القوالب من المكتبة بشكل منفصل.';
async function loadPackage(ref: ApprovedOgrafReference, signal: AbortSignal, remaining: number) {
  const response = await streamApiResponse(approvedGraphicsPackageUrl(ref.candidateId) + '?revision=' + ref.revision,
    { signal, redirect: 'error', cache: 'no-store' });
  const hash = response.headers.get('X-Madar-Package-Sha256') ?? '';
  if (response.headers.get('X-Madar-Package-Revision') !== String(ref.revision) ||
      !/^[a-f0-9]{64}$/.test(hash) || !response.headers.get('Content-Type')?.startsWith('application/octet-stream')) {
    await response.body?.cancel();
    throw new Error(missing);
  }
  if (Number(response.headers.get('Content-Length')) > remaining) {
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > remaining) throw new Error(tooLarge);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') !== hash) throw new Error(missing);
  return { hash, bytes };
}

// Prepare rehearsal data only. Never unpack or execute the approved designs.
export async function buildRundownBundle(stories: BulletinStory[], signal: AbortSignal, load = loadPackage) {
  const refs = new Map<string, ApprovedOgrafReference>();
  const rundown = stories.filter(s => !s.killed && !s.floated).flatMap(story => {
    const items = ografInstancesSchema.parse(story.ografInstances ?? []).filter(item => !item.hidden);
    const timing = ografTimingError(items, story.clipSeconds || story.manualSeconds, story.approvedOgraf ? story.approvedOgrafUsage : null);
    if (timing) throw new Error(timing);
    const cues: object[] = [];
    if (story.approvedOgraf) {
      const usage = ografEditorialUsageSchema.parse(story.approvedOgrafUsage ?? { mode: 'static', values: [] });
      const { reference, values } = boundStaticOgrafSchema.parse({ reference: story.approvedOgraf, mode: 'static', values: usage.values });
      refs.set(reference.candidateId + ':' + reference.revision, reference);
      cues.push({ id: 'primary', reference, values, ...(usage.mode === 'timed' && {
        startMs: usage.inMs, durationMs: usage.outMs - usage.inMs,
      }) });
    }
    for (const item of items) {
      refs.set(item.reference.candidateId + ':' + item.reference.revision, item.reference);
      cues.push(item);
    }
    return cues.length ? [{ storyId: story.id, cues }] : [];
  });
  if (!refs.size) throw new Error('لا توجد قوالب ظاهرة في قصص النشرة.');
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const designs = [];
  let remaining = maxBytes;
  for (const reference of refs.values()) {
    signal.throwIfAborted();
    const { hash, bytes } = await load(reference, signal, remaining);
    const file = 'designs/' + hash + '.zip';
    if (!zip.file(file)) {
      remaining -= bytes.byteLength;
      zip.file(file, bytes, { createFolders: false });
    }
    designs.push({ ...reference, file });
  }
  signal.throwIfAborted();
  zip.file('rundown.json', JSON.stringify({ schemaVersion: 1, purpose: 'REHEARSAL_ONLY', designs, rundown }, null, 2));
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}
