import { ENTITY_ID_PATTERN } from '../shared/collections';
import { PULLABLE_NEWS } from '../shared/newsRundown';
import type { Episode } from '../types';
import type { AuthContext } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { SyncReject } from './syncStampers';

const editable = new Set(['PLANNING', 'IN_PREPARATION', 'PREPARING', 'READY', 'RECORDING', 'RECORDED', 'EDITING']);
const unavailable = 'الخبر غير متاح للربط بهذه الحلقة ضمن صلاحياتك.';

/** Check only newly introduced references. An unrelated edit must not require access to historical sources. */
export function checkEpisodeNewsLinks(db: NewsroomDatabase, auth: AuthContext, before: Episode | null, after: Episode) {
  const introduced = new Set<string>();
  for (const key of ['rundown', 'rundownSegments'] as const) {
    const next = after[key];
    if (!Array.isArray(next)) continue;
    const prior = new Map<string, string | undefined>();
    const oldRows = before?.[key];
    for (const row of Array.isArray(oldRows) ? oldRows : []) {
      if (row?.newsId) prior.set(row.id, row.newsId);
    }
    const seen = new Set<string>();
    const added = new Set<string>();
    for (const row of next) {
      const id = row?.newsId;
      if (id == null || id === '') continue;
      const unchanged = prior.get(row.id) === id;
      prior.delete(row.id);
      if (seen.has(id) && (!unchanged || added.has(id))) throw new SyncReject('INVALID', 'هذا الخبر موجود في الحلقة بالفعل. افتح الفقرة المرتبطة به.');
      seen.add(id);
      if (unchanged) continue;
      if (typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) throw new SyncReject('INVALID', unavailable);
      added.add(id);
      introduced.add(id);
    }
  }
  if (!introduced.size) return;
  if (before && !auth.can('episodes.edit') && !auth.can('rundown.edit')) {
    throw new SyncReject('FORBIDDEN', 'ربط الأخبار يتطلب صلاحية تعديل الحلقة أو الرانداون.');
  }
  if ((before && !editable.has(before.status)) || !editable.has(after.status) || db.getRow('onAir', after.id)?.d.status === 'LIVE') {
    throw new SyncReject('INVALID', 'لا يمكن ربط خبر بحلقة على الهواء أو خارج مرحلة الإعداد والتحرير.');
  }
  const access = coverageRecordAccess(db, auth);
  const checkScope = (record: { stationId?: string; ownerStationId?: string }, module: 'news' | 'programmes') => {
    for (const station of [record.stationId, record.ownerStationId]) {
      if (station && (!stationBindingVisible(auth, station, access.settings) || !moduleAllowed(auth, module, station))) {
        throw new SyncReject('FORBIDDEN', unavailable);
      }
    }
  };
  if (before) {
    if (!access.canRead('episodes', db.getRow('episodes', after.id))) throw new SyncReject('FORBIDDEN', unavailable);
    checkScope(before, 'programmes');
  }
  if (!canRead(auth, 'episodes', after, (collection, id) => db.getRow(collection, id)?.d)) throw new SyncReject('FORBIDDEN', unavailable);
  checkScope(after, 'programmes');
  for (const id of new Set([before?.programId, after.programId])) {
    if (!id) continue;
    const program = db.getRow('programs', id);
    if (!program || program.d.deletedAt) throw new SyncReject('FORBIDDEN', unavailable);
    checkScope(program.d, 'programmes');
  }
  for (const id of introduced) {
    const article = db.getRow('news', id);
    if (!access.canRead('news', article)) throw new SyncReject('FORBIDDEN', unavailable);
    checkScope(article.d, 'news');
    if (!PULLABLE_NEWS.includes(article.d.status)) throw new SyncReject('INVALID', 'أرسل الخبر للمراجعة أولًا قبل ربطه بالحلقة.');
  }
}
