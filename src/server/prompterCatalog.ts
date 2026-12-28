import { Router, type RequestHandler } from 'express';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import { episodeAiReviewPending, type AiReviewFields } from '../shared/aiHumanReview';
import { byRank, nextApprovalStep, plainText, STORY_TYPES, type Bulletin, type BulletinStory } from '../shared/bulletins';
import { ENTITY_ID_PATTERN, type CollectionName, type EntityRow } from '../shared/collections';
import { stationsOf } from '../shared/stations';
import type { Episode, RundownSegment } from '../types';
import { requireAuth, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { canUsePrompter } from './prompterSessions';

const day = z.strictObject({ date: z.iso.date(), kind: z.enum(['bulletin', 'episode']) });
const selection = day.extend({ id: z.string().regex(ENTITY_ID_PATTERN) });
type Day = z.infer<typeof day>;
type Copy = { id: string; title: string; text: string };
type Binding = { stationId?: string; ownerStationId?: string };
type Visibility = Binding & AiReviewFields & {
  deletedAt?: string | null; hidden?: boolean; notApproved?: boolean; killed?: boolean; floated?: boolean;
};
const unavailable = { error: 'لم يتوفر نص معتمد للقراءة في هذا الموعد.' };
const pending = '⟨القصة بانتظار اعتماد محرر النشرة⟩';

// Preserve the same paragraph boundaries and spacing as PrompterControl so
// the caller can synchronize either route using the digest of JSON.stringify(items).
function readerText(value: unknown): string {
  if (typeof value !== 'string') return '';
  if (!/[<&]/.test(value)) return value.trim();
  const clean = sanitizeHtml(value, {
    allowedTags: ['p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    allowedAttributes: {}, parseStyleAttributes: false,
    nonTextTags: ['head', 'script', 'style', 'textarea', 'option', 'noscript', 'template', 'iframe', 'svg', 'aside', 'hidden-copy'],
    transformTags: {
      '*': (tagName, attrs) => {
        const hidden = 'hidden' in attrs || 'data-comment' in attrs || attrs['aria-hidden']?.toLowerCase() === 'true' ||
          /(?:^|\s)(?:hidden|sr-only)(?:\s|$)/.test(attrs.class ?? '') ||
          /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*[-+]?(?:0+(?:\.0*)?|\.0+)%?(?![\d.]))/i
            .test((attrs.style ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
        return { tagName: hidden ? 'hidden-copy' : tagName, attribs: {} };
      },
    },
  });
  return plainText(clean).replace(/<[^>]*>/gu, '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n').trim();
}
const spoken = (value: unknown) => readerText(value).replace(/\[[^\]]*(?:\]|$)/gu, ' ')
  .replace(/[^\S\n]+/gu, ' ').replace(/ *\n */g, '\n').trim();
const stationMatches = (data: Binding, station: string) =>
  (!data.stationId || data.stationId === station) && (!data.ownerStationId || data.ownerStationId === station);
function visible(data: Visibility, station: string) {
  return stationMatches(data, station) && !data.deletedAt && !data.hidden && !data.killed && !data.floated;
}
const reviewed = (data: Visibility) => !data.notApproved && (!data.aiAssisted || !!data.aiReview);

function source(db: NewsroomDatabase, actor: AuthContext, show: EntityRow, query: Day, catalogOnly: boolean) {
  const station = actor.user.stationId!;
  if (show.deleted || !show.d || show.id !== show.d.id || !ENTITY_ID_PATTERN.test(show.id) ||
      !visible(show.d, station) || !reviewed(show.d)) return;
  const lookup = (c: CollectionName, id: string) => c === show.c && id === show.id ? show.d : db.getRow(c, id)?.d;
  if (!canRead(actor, show.c, show.d, lookup)) return;
  const items: Copy[] = [];
  let readable = false;
  const add = (id: string, heading: unknown, value: unknown, approved = true) => {
    const text = approved ? spoken(value) : pending;
    if (approved && text) readable = true;
    if (!catalogOnly) {
      const title = (approved && spoken(heading)) || 'فقرة ' + (items.length + 1);
      items.push({ id, title, text });
    }
  };
  if (query.kind === 'bulletin') {
    const b = show.d as Bulletin;
    if (show.c !== 'bulletins' || b.date !== query.date || (b.stationId ?? b.ownerStationId) !== station) return;
    const rows = db.listBulletinStories(show.id).sort((a, b) => byRank(a.d, b.d));
    for (const row of rows) {
      const s = row.d as BulletinStory;
      if (row.deleted || !s || s.id !== row.id || !ENTITY_ID_PATTERN.test(s.id) || s.bulletinId !== show.id ||
          !visible(s, station) || !canRead(actor, 'bulletinStories', s, lookup)) continue;
      const type = STORY_TYPES.find(t => t.id === s.type);
      if (!type) continue;
      // Before multi-step approvals, signed copies had no approvals array.
      const signed = s.approvals == null ? !b.approvalSteps?.length :
        Array.isArray(s.approvals) && !nextApprovalStep(b, s);
      const approved = s.status === 'APPROVED' && !!s.approvedById && !!s.approvedAt && signed && reviewed(s);
      add(s.id, s.slug, type.read ? s.script : '', approved);
      if (catalogOnly && readable) break;
    }
  } else {
    const ep = show.d as Episode;
    if (show.c !== 'episodes' || typeof ep.broadcastDate !== 'string' || ep.broadcastDate.slice(0, 10) !== query.date ||
        !['READY_FOR_BROADCAST', 'ON_AIR'].includes(ep.status) || episodeAiReviewPending(ep) ||
        typeof ep.programId !== 'string' || !ep.programId) return;
    // The parent programme determines the station. Neither its reusable template nor
    // a draft introduction or a list of questions is an approved rundown segment.
    const program = db.getRow('programs', ep.programId);
    const p = program?.d;
    if (!p || program.deleted || p.id !== ep.programId || p.deletedAt || (p.stationId || p.ownerStationId) !== station ||
        !stationMatches(p, station) || !canRead(actor, 'programs', p, lookup)) return;
    const segments = ep.rundown ?? ep.rundownSegments;
    if (!Array.isArray(segments)) return;
    const ids = new Set<string>();
    for (const s of segments as (RundownSegment & Visibility)[]) {
      if (!s || typeof s.id !== 'string' || !s.id.trim() || s.id.length > 256 || /[<>\x00-\x1f\x7f]/u.test(s.id) ||
          ids.has(s.id) || (s.episodeId && s.episodeId !== ep.id)) return;
      ids.add(s.id);
      if (!visible(s, station) || String(s.segmentType) === 'GROUP' || (catalogOnly && readable)) continue;
      add(s.id, s.title, s.scriptText ?? s.script, reviewed(s));
    }
  }
  if (!readable) return;
  const time = typeof show.d.startTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(show.d.startTime)
    ? show.d.startTime.slice(0, 5) : '';
  return { metadata: { id: show.id, title: spoken(show.d.title) || 'الملقّن', time }, items };
}

export function prompterCatalog(db: NewsroomDatabase) {
  const router = Router();
  const read = (catalogOnly: boolean): RequestHandler => (req, res) => {
    const parsed = (catalogOnly ? day : selection).safeParse(req.query);
    if (!parsed.success || Object.keys(req.body).length) return res.status(400).json({ error: 'تحقّق من التاريخ ونوع العرض ومعرّفه.' });
    const query = parsed.data;
    const actor = req.auth!;
    const station = actor.user.stationId;
    if (!station || !canUsePrompter(actor, station, query.kind) ||
        !stationsOf(db.getRow('settings', 'singleton')?.d).some(s => s.id === station)) {
      return res.status(403).json({ error: 'قراءة هذا النوع من الملقّن غير متاحة لحسابك أو محطتك.' });
    }
    const collection = query.kind === 'bulletin' ? 'bulletins' : 'episodes';
    if ('id' in query && typeof query.id === 'string') {
      const show = db.getRow(collection, query.id);
      const copy = show && source(db, actor, show, query, false);
      if (!copy) return res.status(404).json(unavailable);
      const { items } = copy;
      if (items.length > 500 || copy.metadata.title.length > 300 || items.some(item => item.title.length > 300 || item.text.length > 40_000) ||
          items.reduce((size, item) => size + item.text.length, 0) > 500_000) {
        return res.status(413).json({ error: 'يتجاوز النص حدود الملقّن. قسّمه إلى ملفات أقصر.' });
      }
      return res.json({ version: 1, title: copy.metadata.title, active: 0, items });
    }
    const items = db.listBroadcastDates(collection, query.date, query.date).flatMap(show => {
      const copy = source(db, actor, show, query, true);
      return copy ? [copy.metadata] : [];
    });
    items.sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
    return res.json({ items });
  };
  router.get('/catalog', requireAuth, read(true));
  router.get('/script', requireAuth, read(false));
  return router;
}
