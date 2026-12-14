import { Router } from 'express';
import { z } from 'zod';
import { guestRowLimit, organizationName, reviewGuestRows, type GuestProfile } from '../shared/guestTransfer';
import { newId } from '../shared/ids';
import { normalizeArabic } from '../shared/search';
import type { AuthContext } from './auth';
import { currentBusinessActor, requirePermission } from './auth';
import { recordAuditEntry } from './businessAudit';
import { changeBus } from './changeBus';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const optional = z.string().trim().optional();
const guest = z.strictObject({
  fullName: z.string().trim(), organization: optional, jobTitle: optional, specialty: optional,
  phone: optional, email: optional, notes: optional,
});
const rows = z.array(z.strictObject({ row: z.int().positive(), guest })).min(1).max(guestRowLimit);
const output = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('all'), includeContacts: z.boolean() }),
  z.object({ scope: z.literal('organization'), organization: z.string().trim().min(1), includeContacts: z.boolean() }),
  z.object({ scope: z.literal('selected'), ids: z.array(z.string().min(1)).min(1), includeContacts: z.boolean() }),
]);

function directory(sync: SyncService, actor: AuthContext) {
  const people = new Map<string, GuestProfile>();
  let cursor: string | null = null;
  for (;;) {
    const page = sync.collectionPage(actor, 'guests', cursor, 100);
    if (!page) throw new BusinessWriteError(403, 'دليل الضيوف غير متاح لحسابك.');
    for (const row of page.rows) {
      if (!row.deleted && row.d && !row.d.deletedAt) people.set(row.id, row.d);
    }
    if (!page.hasMore) break;
    if (!page.cursor || page.cursor === cursor) throw new BusinessWriteError(409, 'تعذّرت قراءة كامل المكتبة. أعد المحاولة.');
    cursor = page.cursor;
  }
  return people;
}

export function guestTransferRouter(db: NewsroomDatabase, sync: SyncService) {
  const router = Router();
  router.use(requirePermission('guests.manage'), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.post(['/summary', '/preview', '/import', '/export'], (req, res) => {
    const writing = req.path === '/import';
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, writing);
      if (!actor || actor.user.id !== req.body?.actorId || !actor.can('guests.manage')) {
        throw new BusinessWriteError(403, 'أعد فتح الدليل بحساب لديه صلاحية إدارة الضيوف.');
      }
      if (writing) db.lockMeta('guest-transfer:v1', '1');
      const people = directory(sync, actor);
      const all = [...people.values()];
      if (req.path === '/summary') {
        const groups = new Map<string, { name: string; count: number }>();
        for (const person of all) {
          const name = organizationName(person.organization);
          const key = normalizeArabic(name);
          const group = groups.get(key) ?? { name, count: 0 };
          group.count++;
          groups.set(key, group);
        }
        return { total: people.size, organizations: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar')) };
      }
      if (req.path === '/export') {
        const result = output.safeParse(req.body);
        if (!result.success) throw new BusinessWriteError(400, 'اختر مجموعة الضيوف المراد تصديرها.');
        const spec = result.data;
        let selected = all;
        if (spec.scope === 'selected') {
          selected = [...new Set(spec.ids)].map(id => {
            const person = people.get(id);
            if (!person) throw new BusinessWriteError(409, 'تغيّرت قائمة الضيوف المحدّدين. حدّث الدليل قبل التصدير.');
            return person;
          });
        }
        if (spec.scope === 'organization') {
          selected = all.filter(item => normalizeArabic(organizationName(item.organization)) === normalizeArabic(spec.organization));
        }
        if (!selected.length) throw new BusinessWriteError(409, 'لا يوجد ضيوف في النطاق المحدّد.');
        recordAuditEntry(db, actor.user, 'GUEST_EXPORT', 'GUEST', 'library', 'INFO',
          'تصدير ' + selected.length + ' من الضيوف ' + (spec.includeContacts ? 'مع بيانات التواصل والملاحظات' : 'دون معلومات الاتصال'));
        return selected.map(({ fullName, organization, jobTitle, specialty, phone, email, notes }) => ({
          fullName, organization, jobTitle, specialty, ...(spec.includeContacts && { phone, email, notes }),
        }));
      }
      const result = rows.safeParse(req.body.rows);
      if (!result.success) throw new BusinessWriteError(400, 'تحقّق من حقول الملف وعدد الصفوف.');
      const reviewed = reviewGuestRows(result.data, all);
      if (!writing) return reviewed;
      if (reviewed.some(item => item.status !== 'ready')) {
        throw new BusinessWriteError(409, 'وجدنا صفًا مكررًا أو غير صالح. لم يُحفظ أي ضيف. أعد المعاينة.');
      }
      const createdAt = new Date().toISOString();
      const saved = sync.apply(actor, reviewed.map(({ guest }) => {
        const id = newId('gst');
        return { c: 'guests', op: 'upsert', id, d: { id, fullName: guest.fullName,
          organization: organizationName(guest.organization), jobTitle: guest.jobTitle || '', specialty: guest.specialty || '',
          phone: guest.phone || '', email: guest.email || '', notes: guest.notes || '', avatarUrl: '/avatar.svg',
          totalAppearances: 0, createdAt } };
      }), req.ip, false);
      if (saved.some(item => !item.ok)) throw new BusinessWriteError(409, 'تعذّر حفظ المجموعة. لم يُضف أي ضيف، راجع البيانات وأعد المحاولة.');
      recordAuditEntry(db, actor.user, 'GUEST_IMPORT', 'GUEST', 'library', 'INFO', 'استيراد ' + saved.length + ' من الضيوف');
      return { count: saved.length };
    });
    if (writing || req.path === '/export') changeBus.emit('rev', db.currentRev());
    res.json({ data });
  });
  return router;
}
