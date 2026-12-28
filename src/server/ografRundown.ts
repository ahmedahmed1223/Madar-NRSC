import { createHash } from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { bulletinClipUploadId, bulletinMediaReviewIssue } from '../shared/bulletinMediaReview';
import { plainText, storyTypeOf } from '../shared/bulletins';
import { stationTimeZone } from '../shared/dates';
import { ografEditorialUsageSchema, ografEditorialValuesMatch } from '../shared/ografEditorialFields';
import { ografInstancesSchema, ografTimingError, type OgrafInstance } from '../shared/ografInstances';
import { stationInAccountScope } from './accountStationScope';
import { currentBusinessActor, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { readGraphicsCertificationArtifact } from './graphicsCertificationArtifacts';
import { approvedOgrafReferenceSchema, approvedRundownDesign } from './graphicsStudioDraftsRouter';
import { moduleAllowed } from './moduleAccess';
import { controlSelection, controlSource, type ControlSelection } from './ografControlSource';
import { canRead } from './policy';
import { anchorIssue, scriptCues } from '../shared/ografScript';

const input = z.strictObject({
  version: z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).refine(Number.isSafeInteger),
  snapshot: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  includeDocuments: z.literal('1').optional(),
});
type Cue = Omit<OgrafInstance, 'hidden' | 'layer'> & { layer?: number };
type Design = NonNullable<ReturnType<typeof approvedRundownDesign>>;
type Pin = OgrafInstance['reference'] & Pick<Design, 'format' | 'packageSha256'> & { packagePath: string };
const maxBytes = 12 * 1024 * 1024;
const label = (text: string, fallback: string) => plainText(text)
  .replace(/[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 240) || fallback;
const stale = () => ({ status: 409, error: 'تغيّرت النشرة أو تعذّر التحقق من رسوماتها المعتمدة. أعد قراءة النشرة.' });
const large = () => ({ status: 413, error: 'تجاوز حجم رسومات النشرة 12 ميغابايت. قلّل عدد العناصر أو حجم الصور.' });

export function hasGraphicsRundownScope(actor: AuthContext) {
  const station = actor.user.stationId;
  return !!station && !!actor.user.departmentId && actor.can('rundown.view') && actor.can('media.view') &&
    !assignedWorkOnly(actor.can) && stationInAccountScope(actor.user, station, actor.accountScopeSettings) &&
    (['bulletins', 'media'] as const).every(key => moduleAllowed(actor, key, station) &&
      actor.moduleScopeAllowed?.(key, station) !== false);
}

function manifest(db: NewsroomDatabase, actor: AuthContext, id: string, query: z.infer<typeof input>,
  selector?: ControlSelection, collectPackages = false) {
  const station = actor.user.stationId;
  if (!station || !hasGraphicsRundownScope(actor)) {
    return { status: 403, error: 'لا تتاح رسومات النشرة ضمن نطاق حسابك.' };
  }
  const show = db.getRow(selector?.kind === 'episode' ? 'episodes' : 'bulletins', id);
  const source = show && controlSource(db, actor, show, selector);
  if (!show || !source) {
    return { status: 404, error: 'النشرة غير متاحة.' };
  }
  if (show.v !== query.version) return stale();
  const { lookup } = source;
  const designs: Pin[] = [];
  const definitions = new Map<string, Design>();
  const rundown: { storyId: string; slug: string; version: number; cues: Cue[] }[] = [];
  let bytes = 0;
  for (const story of source.rows) {
    const items = ografInstancesSchema.safeParse(story.ografInstances ?? []);
    if (!items.success) return stale();
    const timing = ografTimingError(items.data, story.clipSeconds || story.manualSeconds, story.approvedOgraf ? story.approvedOgrafUsage : null);
    if (timing) return { status: 409, error: timing };
    const cues: Cue[] = [];
    // Match the existing ZIP's primary cue. A timed primary must still point to the same local video.
    if (story.approvedOgraf) {
      const ref = approvedOgrafReferenceSchema.safeParse(story.approvedOgraf);
      const usage = ografEditorialUsageSchema.safeParse(story.approvedOgrafUsage ?? { mode: 'static', values: [] });
      if (!ref.success || !usage.success) return stale();
      const primary: Cue = { id: 'primary', reference: ref.data, values: usage.data.values };
      if (usage.data.mode === 'timed') {
        const { uploadId, inMs, outMs } = usage.data;
        const clip = story.clipMediaId && lookup('media', story.clipMediaId);
        const file = db.getUpload(uploadId);
        if (!story.type || !storyTypeOf(story.type).clip || story.clipUrl || !clip || clip.deletedAt || clip.trashedAt ||
            clip.privateMessageMedia || clip.mediaType !== 'VIDEO' || !canRead(actor, 'media', clip, lookup) ||
            bulletinClipUploadId(clip) !== uploadId || bulletinMediaReviewIssue(story.mediaReview, story.clipMediaId, clip) ||
            !file || file.scope !== 'media' || !file.mimeType.startsWith('video/') || file.sizeBytes <= 0 ||
            !Number.isFinite(clip.durationSeconds) || outMs > clip.durationSeconds * 1000 ||
            (story.clipSeconds != null && outMs > story.clipSeconds * 1000)) return stale();
        primary.startMs = inMs;
        primary.durationMs = outMs - inMs;
      }
      cues.push(primary);
    } else if (story.approvedOgrafUsage) return stale();
    if (items.data.some(item => item.scriptAnchor) && anchorIssue(items.data, scriptCues(story.script ?? ''))) return stale();
    for (const { hidden, scriptAnchor: _anchor, ...item } of items.data) if (!hidden) cues.push(item);
    for (const { reference, values } of cues) {
      const key = reference.candidateId + ':' + reference.revision;
      let design = definitions.get(key);
      if (!design) {
        // Keep the control manifest within the same row limits as Show.Parse on Windows.
        if (definitions.size >= 256) return { status: 413, error: 'يتجاوز عدد التصاميم المختلفة في ملف الكنترول 256 تصميمًا.' };
        design = approvedRundownDesign(db, actor, reference, { stationId: station }, !!query.includeDocuments);
        if (!design) return stale();
        if (query.includeDocuments && !design.document) {
          return { status: 409, error: 'يتطلب ملف الكنترول المحلي قوالب مدار الأصلية. يتضمن هذا الترتيب قالبًا خارجيًا.' };
        }
        definitions.set(key, design);
        const packagePath = '/api/v1/graphics-studio/drafts/library/' + reference.candidateId + '/package?revision=' + reference.revision;
        const pin = { ...reference, packagePath, packageSha256: design.packageSha256, format: design.format };
        designs.push(pin);
        bytes += Buffer.byteLength(JSON.stringify(pin));
        if (design.document) bytes += Buffer.byteLength(JSON.stringify(design.document));
        if (bytes > maxBytes) return large();
      }
      if (!ografEditorialValuesMatch({ mode: 'static', values }, design.fields, true)) return stale();
    }
    if (cues.length) {
      if (rundown.length >= 5000) return { status: 413, error: 'يتجاوز عدد قصص الجرافيك في ملف الكنترول 5000 قصة.' };
      const entry = { storyId: story.id, slug: label(story.slug, story.id), version: story.version, cues };
      bytes += Buffer.byteLength(JSON.stringify(entry));
      if (bytes > maxBytes) return large();
      rundown.push(entry);
    }
  }
  const data = { schemaVersion: 1, purpose: 'REHEARSAL_ONLY', bulletinId: source.showId, version: show.v,
    bulletinTitle: label(source.title, show.id), designs, rundown };
  // The package hashes pin the same designs whether documents are embedded or fetched separately.
  const snapshot = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  if (query.snapshot && query.snapshot !== snapshot) return stale();
  const receipts = query.includeDocuments || collectPackages ? [...definitions.values()].map(d => d.receipt) : [];
  if (query.includeDocuments) {
    for (const [index, design] of [...definitions.values()].entries()) {
      Object.assign(designs[index], { document: design.document });
    }
  }
  return { data: { ...data, snapshot }, receipts };
}

export function controlCatalog(db: NewsroomDatabase, actor: AuthContext, date: string, studioKind?: ControlSelection['kind']) {
  const items = [];
  for (const collection of ['bulletins', 'episodes'] as const) {
    const kind = collection === 'episodes' ? 'episode' : 'bulletin';
    if (studioKind && kind !== studioKind) continue;
    for (const row of db.listBroadcastDates(collection, date, date)) {
      const selection = controlSelection.safeParse({ kind, id: row.id, date });
      if (!selection.success) continue;
      // The listing never reads package files or returns scripts, field values or template references.
      // A selection runs full verification again, including the stored artifact checks.
      const result = manifest(db, actor, row.id, { version: row.v }, selection.data);
      if ('error' in result || !result.data.rundown.length ||
          (!studioKind && result.data.designs.some(pin => pin.format !== 'madar-template-v1'))) continue;
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(row.d.startTime) ? row.d.startTime.slice(0, 5) : '';
      items.push({ kind, id: row.id, title: result.data.bulletinTitle, time, version: row.v });
    }
  }
  items.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.id.localeCompare(b.id));
  const timeZone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) ?? 'UTC';
  return { date, timeZone, items };
}

export async function verifiedRundown(db: NewsroomDatabase, actor: AuthContext, id: string, query: z.infer<typeof input>,
  reauthorize = () => currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId }),
  selector?: ControlSelection) {
  const result = manifest(db, actor, id, query, selector);
  if ('error' in result) return result;
  if (result.receipts.length) {
    try {
      for (const { artifactRef, packageSize, packageSha256 } of result.receipts) {
        await readGraphicsCertificationArtifact(db.dataDir, artifactRef, packageSize, packageSha256);
      }
    } catch { return { status: 409, error: 'تعذّر التحقق من سلامة حزمة القالب المعتمدة.' }; }
    // A permission or story change while reading the artifacts must win.
    const current = reauthorize();
    if (!current) return { status: 401, error: 'انتهت جلسة المستخدم.' };
    const latest = manifest(db, current, id, { ...query, snapshot: result.data.snapshot }, selector);
    if ('error' in latest) return latest;
    if (JSON.stringify(latest.receipts) !== JSON.stringify(result.receipts)) return stale();
  }
  if (Buffer.byteLength(JSON.stringify({ data: result.data })) > maxBytes) return large();
  return { data: result.data };
}

/** Share only approved, read-only exports between operators and explicitly granted studio devices. */
export function ografStudioControl(db: NewsroomDatabase, recheckDevice?: (request: Request) => AuthContext | null) {
  const router = Router();
  const day = controlSelection.omit({ id: true });
  const selected = controlSelection.extend({ version: input.shape.version });
  let building = 0;
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!hasGraphicsRundownScope(req.auth!)) return res.sendStatus(403);
    next();
  });
  router.get('/catalog', (req, res) => {
    const parsed = day.safeParse(req.query);
    if (!parsed.success) return res.sendStatus(400);
    return res.json(controlCatalog(db, req.auth!, parsed.data.date, parsed.data.kind));
  });
  router.get('/playlist', async (req, res) => {
    const parsed = selected.safeParse(req.query);
    if (!parsed.success) return res.sendStatus(400);
    const { version, ...selector } = parsed.data;
    const actor = req.auth!;
    const result = manifest(db, actor, selector.id, { version }, selector, true);
    if ('error' in result) return res.status(result.status).json({ error: result.error });
    const { designs, rundown, snapshot } = result.data;
    if (!rundown.length || !designs.length) return res.sendStatus(409);
    if (building >= 2) return res.set('Retry-After', '3').sendStatus(429);
    building++;
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      // Identical approved content must have a stable identity across sessions so
      // reopening the API selection can recover its private layer/row preferences.
      const entry = { createFolders: false, date: new Date('2000-01-01T00:00:00Z') };
      const index = {
        schemaVersion: 1, purpose: 'REHEARSAL_ONLY',
        designs: designs.map(({ candidateId, revision, packageSha256 }) =>
          ({ candidateId, revision, file: 'designs/' + packageSha256 + '.zip' })),
        rundown: rundown.map(({ storyId, cues }) => ({ storyId,
          cues: cues.map(cue => cue.id === 'primary' ? cue : { ...cue, hidden: false }) })),
      };
      const json = JSON.stringify(index);
      if (Buffer.byteLength(json) > maxBytes) return res.sendStatus(413);
      let remaining = 96 * 1024 * 1024;
      for (const [i, { artifactRef, packageSize, packageSha256 }] of result.receipts.entries()) {
        if (res.destroyed) return;
        const file = index.designs[i].file;
        if (zip.file(file)) continue;
        if (packageSize > 32 * 1024 * 1024 || (remaining -= packageSize) < 0) return res.sendStatus(413);
        const bytes = await readGraphicsCertificationArtifact(db.dataDir, artifactRef, packageSize, packageSha256);
        zip.file(file, bytes, entry);
      }
      zip.file('rundown.json', json, entry);
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      if (bytes.length > 100 * 1024 * 1024) return res.sendStatus(413);
      const digest = createHash('sha256').update(bytes).digest('hex');
      // Recheck scope, approval, script pins and content after the last async read.
      const current = recheckDevice ? recheckDevice(req) :
        currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId });
      if (!current) return res.sendStatus(401);
      const check = manifest(db, current, selector.id, { version, snapshot }, selector, true);
      if ('error' in check) return res.status(check.status).json({ error: check.error });
      if (JSON.stringify(check.receipts) !== JSON.stringify(result.receipts)) return res.sendStatus(409);
      res.set('X-Madar-Package-Sha256', digest);
      res.set('X-Content-Type-Options', 'nosniff');
      return res.type('application/zip').send(bytes);
    } catch {
      if (!res.destroyed) return res.status(409).json({ error: 'تعذّر التحقق من حزمة الجرافيك المعتمدة. أعد قراءة القائمة.' });
    } finally { building--; }
  });
  return router;
}

export function ografRundown(db: NewsroomDatabase): RequestHandler {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const query = input.safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: 'راجع رقم النسخة ومعرّف اللقطة وخيار إرفاق التصاميم.' });
    const result = await verifiedRundown(db, req.auth!, String(req.params.id), query.data);
    if ('error' in result) return res.status(result.status).json({ error: result.error });
    return res.json({ data: result.data });
  };
}
