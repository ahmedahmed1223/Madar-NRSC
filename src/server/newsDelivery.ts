import { createHash, createHmac, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { contentDenial, isUnderEmbargo, plainText } from '../shared/newsWorkflow';
import { editorialDefaults } from '../shared/editorialDefaults';
import { newsApprovalBlock } from '../shared/newsApproval';
import type { DeliveryMode, NewsReceipt, NewsDeliveryOptions } from '../shared/newsDelivery';
import type { NewsItem } from '../types';
import type { NewsDestination } from './newsDestinations';
import { currentBusinessActor, requireAuth, requirePermission, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import { deliveryApproved, stampDeliveryApproval } from './newsDeliveryApproval';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';
import { requireModule } from './moduleAccess';

const revision = z.number().int().positive();
const submission = z.union([
  z.strictObject({ version: revision, site: z.enum(['aqsa', 'plus']), mode: z.enum(['draft', 'publish']) }),
  z.strictObject({ version: revision, mode: z.literal('approve') }),
]);
const acknowledgement = z.object({
  key: z.string(), state: z.enum(['draft', 'published']),
  url: z.string().max(2048).url().optional(),
  positions: z.array(z.enum(['home','breaking','dossier','coverage'])).max(4).default([]),
});
type Attempt = { id: string; userId: string; started: number; result: NewsReceipt['state'] };
type Entry = { log: Attempt[]; receipt?: NewsReceipt };
const read = (data: string | null): Entry => data ? JSON.parse(data) : { log: [] };
const modes = (item: NewsItem, site: NewsDestination): DeliveryMode[] =>
  site.publish && item.status === 'PUBLISHED' ? ['draft', 'publish'] : ['draft'];

function distributionBlock(item: NewsItem, auth: AuthContext) {
  if (!['APPROVED', 'PUBLISHED'].includes(item.status) || contentDenial(item, 'APPROVED') ||
      plainText(item.title).length < 5) return 'يلزم اعتماد خبر مكتمل قبل التوزيع.';
  if ((item.embargoUntil && !Number.isFinite(Date.parse(item.embargoUntil))) || isUnderEmbargo(item)) return 'راجع موعد رفع الحظر قبل التوزيع.';
  if (item.isBreaking) {
    if (!auth.can('news.breaking_push')) return 'تحتاج صلاحية إطلاق الأخبار العاجلة.';
    if (!item.breakingUntil || !(Date.parse(item.breakingUntil) > Date.now())) {
      return 'حدّث مدة العاجل أو أوقف صفة العاجل قبل التوزيع.';
    }
  }
  return undefined;
}

function access(db: NewsroomDatabase, auth: AuthContext, id: string, destinations: NewsDestination[]) {
  const row = db.getRow('news', id);
  const item = row?.d as (NewsItem & { ownerStationId?: string }) | undefined;
  const settings = db.getRow('settings', 'singleton')?.d;
  if (!row || !item || item.id !== id || item.deletedAt || !item.stationId || assignedWorkOnly(auth.can) ||
      !auth.can('news.view') || !canRead(auth, 'news', item) || !auth.moduleAllowed?.('news') ||
      ![item.stationId, item.ownerStationId].every(station => !station ||
        (stationBindingVisible(auth, station, settings) && auth.moduleAllowed?.('news', station)))) return null;
  const allowed = destinations.filter(d => d.stations.includes(item.stationId!));
  const blockedReason = distributionBlock(item, auth);
  const approved = !!allowed.length && !blockedReason && deliveryApproved(db, item);
  const reviewBlock = !approved && !blockedReason
    ? newsApprovalBlock({ ...item, status: 'UNDER_REVIEW' }, auth.user.id, editorialDefaults(settings, item.stationId))
    : null;
  return { version: row.v, item, allowed, approved, blockedReason: blockedReason ?? reviewBlock ?? undefined };
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const keyOf = (news: NewsItem, version: number, site: NewsDestination, mode: DeliveryMode) =>
  digest(JSON.stringify(['news/v1', news.stationId, news.id, version, site.id, site.publicOrigin, mode]));
const receiptOf = (entry: Entry) => entry.receipt?.state === 'sending' && Date.now() - entry.receipt.at >= 30_000
  ? { ...entry.receipt, state: 'uncertain' as const } : entry.receipt ?? null;

async function send(site: NewsDestination, item: NewsItem, version: number, mode: DeliveryMode, key: string) {
  // A busy database can finish the claim just after the breaking flag expires.
  if (item.isBreaking && !(Date.parse(item.breakingUntil ?? '') > Date.now())) throw Error();
  const timestamp = String(Date.now());
  const body = JSON.stringify({
    key, version, mode, id: item.id, station: item.stationId, site: site.id,
    title: plainText(item.title), summary: plainText(item.summary), content: plainText(item.content), breaking: !!item.isBreaking,
  });
  const signature = createHmac('sha256', site.secret).update(timestamp + '.' + body).digest('hex');
  const response = await fetch(site.endpoint, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'X-Madar-Timestamp': timestamp, 'X-Madar-Signature': 'sha256=' + signature } });
  if (!response.ok || !response.body) throw Error();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 16_384) throw Error();
    chunks.push(Buffer.from(chunk));
  }
  const ack = acknowledgement.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (ack.key !== key || ack.state !== (mode === 'draft' ? 'draft' : 'published')) throw Error();
  if (ack.url) {
    const url = new URL(ack.url);
    if (url.origin !== site.publicOrigin || url.username || url.password || url.search || url.hash) throw Error();
  }
  return { state: ack.state, url: ack.url, positions: ack.positions };
}

export function newsDeliveryRouter(db: NewsroomDatabase, destinations: NewsDestination[]) {
  const router = Router();
  router.use(requireAuth, requirePermission('news.view'), requireModule('news'));
  router.all('/:id', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const auth = req.auth!;
    if (!auth.can('news.publish') && !auth.can('news.approve')) return res.status(403).json({ error: 'صلاحياتك لا تسمح بالتوزيع' });
    const newsId = req.params.id;
    if (req.method === 'GET') {
      if (!destinations.length) return res.json({ version: 0, updatedAt: '', sites: [] });
      const review = access(db, auth, newsId, destinations);
      if (!review) return res.status(404).json({ error: 'المادة غير متاحة' });
      const { item, version, allowed, approved, blockedReason } = review;
      return res.json({
        updatedAt: item.updatedAt, version, blockedReason, approvalRequired: !blockedReason && !approved,
        canApprove: auth.can('news.approve'),
        sites: allowed.map(site => ({
          id: site.id, modes: approved && auth.can('news.publish') ? Object.fromEntries(modes(item, site).map(mode =>
            [mode, receiptOf(read(db.getMeta('newsDelivery:' + keyOf(item, version, site, mode))))])) : {},
        })),
      } satisfies NewsDeliveryOptions);
    }
    if (req.method !== 'POST') return res.sendStatus(405);
    const input = submission.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'حدّد الوجهة والنسخة' });
    const { version } = input.data;
    const denied = { error: 'تحقق من الصلاحية والوجهة واعتماد النسخة وموعد النشر', status: 403 };
    const claimed = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, true);
      if (!actor) return denied;
      const review = access(db, actor, newsId, destinations);
      if (!review || !review.allowed.length) return denied;
      if (review.version !== version) return { status: 409, error: 'تغيّرت النسخة، أعد فتح الخبر قبل الإرسال' };
      if (review.blockedReason) return denied;
      const { item } = review;
      const request = input.data;
      if (request.mode === 'approve') {
        if (!actor.can('news.approve')) return denied;
        if (!review.approved) {
          stampDeliveryApproval(db, item, actor.user.id);
          recordAuditEntry(db, actor.user, 'NEWS_DELIVERY_APPROVED', 'news', item.id, 'INFO',
            'اعتماد نسخة التوزيع رقم ' + version, req.ip);
        }
        return { reply: { approved: true } };
      }
      const { site: id, mode } = request;
      const site = review.allowed.find(s => s.id === id);
      if (!actor.can('news.publish') || !review.approved || !site || !modes(item, site).includes(mode)) return denied;
      const key = keyOf(item, version, site, mode);
      const meta = 'newsDelivery:' + key;
      const entry = read(db.lockMeta(meta, '{"log":[]}'));
      const prior = receiptOf(entry);
      if (prior && prior.state !== 'uncertain') return { reply: prior };
      const attempt: Attempt = { id: randomUUID(), userId: actor.user.id, started: Date.now(), result: 'sending' };
      entry.log.push(attempt);
      entry.receipt = { state: 'sending', attempts: entry.log.length, at: attempt.started };
      db.setMeta(meta, JSON.stringify(entry));
      return { site, item, mode, key, meta, attempt };
    });
    if ('error' in claimed) return res.status(claimed.status).json({ error: claimed.error });
    if ('reply' in claimed) return res.json(claimed.reply);
    const { site, item, mode, key, meta, attempt } = claimed;
    const result = await send(site, item, version, mode, key).catch(() => ({ state: 'uncertain' as const }));
    const receipt = db.transaction(() => {
      const entry = read(db.lockMeta(meta));
      const current = entry.log.at(-1);
      if (current?.id === attempt.id) {
        current.result = result.state;
        entry.receipt = { ...result, at: Date.now(), attempts: entry.log.length };
        db.setMeta(meta, JSON.stringify(entry));
      }
      return receiptOf(entry);
    });
    return res.json(receipt);
  });
  return router;
}
