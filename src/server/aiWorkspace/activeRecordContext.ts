import { createHash } from 'node:crypto';
import { z } from 'zod';
import { redactEditorialExcerpt } from '../../shared/aiStudioGovernance';
import { ENTITY_ID_PATTERN, SINGLETON_ID, type CollectionName } from '../../shared/collections';
import { isUnderEmbargo } from '../../shared/newsWorkflow';
import type { ShiftHandover } from '../../shared/shiftHandovers';
import type { AuthContext } from '../auth';
import { coverageRecordAccess } from '../coverageAccess';
import type { NewsroomDatabase } from '../db';
import { moduleAllowed } from '../moduleAccess';
import { canRead, stationBindingVisible } from '../policy';
import { handoverVisible } from '../shiftHandovers';

const entityId = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');

export const aiWorkspaceActiveRecordRef = z.strictObject({
  kind: z.enum(['news', 'story', 'episode', 'bulletin', 'task', 'wire', 'handover']),
  id: entityId,
});
export type AiWorkspaceActiveRecordRef = z.infer<typeof aiWorkspaceActiveRecordRef>;

export interface ResolvedActiveRecordContext {
  kind: AiWorkspaceActiveRecordRef['kind'];
  id: string;
  version: number;
  label: string;
  title: string;
  text: string;
  revisionHash: string;
}

const clean = (value: unknown, max = 2000) =>
  typeof value === 'string'
    ? redactEditorialExcerpt(value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max))
    : '';

export const flagged = (d: Record<string, unknown>) =>
  d.isPrivate === true ||
  d.private === true ||
  d.isSensitive === true ||
  d.confidential === true ||
  d.privateMessageMedia !== undefined ||
  d.rightsRestricted === true ||
  (d.rights && typeof d.rights === 'object' && (d.rights as { status?: unknown }).status === 'RESTRICTED') ||
  ['restricted', 'confidential', 'classified'].includes(String(d.sensitivity || d.classification || '').toLowerCase());

const kindLabels: Record<AiWorkspaceActiveRecordRef['kind'], string> = {
  news: 'الخبر المفتوح',
  story: 'التغطية المفتوحة',
  episode: 'الحلقة المفتوحة',
  bulletin: 'النشرة المفتوحة',
  task: 'المهمة المفتوحة',
  wire: 'البرقية المفتوحة',
  handover: 'تسليم الوردية المفتوح',
};

export function resolveActiveRecordContext(
  db: NewsroomDatabase,
  actor: AuthContext,
  ref: AiWorkspaceActiveRecordRef,
): ResolvedActiveRecordContext | null {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' && id === SINGLETON_ID ? settings : db.getRow(collection, id)?.d;
  const access = coverageRecordAccess(db, actor);

  let row = null;
  let title = '';
  let lines: string[] = [];

  switch (ref.kind) {
    case 'news': {
      if (!moduleAllowed(actor, 'news')) return null;
      row = db.getRow('news', ref.id);
      if (!access.canRead('news', row)) return null;
      const d = row.d as Record<string, unknown>;
      if (flagged(d) || isUnderEmbargo(d as never)) return null;
      title = clean(d.title, 180) || 'خبر بدون عنوان';
      lines = [
        `الحالة: ${clean(d.status, 40)}`,
        d.summary ? `الملخص: ${clean(d.summary, 900)}` : '',
        d.content ? `المتن: ${clean(d.content, 2600)}` : '',
      ];
      break;
    }
    case 'story': {
      if (!moduleAllowed(actor, 'news')) return null;
      row = db.getRow('stories', ref.id);
      if (!access.canRead('stories', row)) return null;
      const d = row.d as Record<string, unknown>;
      if (flagged(d)) return null;
      title = clean(d.title, 180) || 'تغطية بدون عنوان';
      lines = [
        d.status ? `الحالة: ${clean(d.status, 40)}` : '',
        d.description ? `الوصف: ${clean(d.description, 2400)}` : '',
        Array.isArray(d.keywords) ? `الكلمات المفتاحية: ${clean((d.keywords as unknown[]).join('، '), 400)}` : '',
      ];
      break;
    }
    case 'episode': {
      if (!moduleAllowed(actor, 'programmes')) return null;
      row = db.getRow('episodes', ref.id);
      if (!access.canRead('episodes', row)) return null;
      const d = row.d as Record<string, unknown>;
      if (flagged(d)) return null;
      title = clean(d.title, 180) || 'حلقة بدون عنوان';
      const brief = (d.brief && typeof d.brief === 'object' ? d.brief : {}) as Record<string, unknown>;
      const topics = Array.isArray(d.topics)
        ? (d.topics as { title?: unknown }[]).map(t => clean(t?.title, 120)).filter(Boolean).slice(0, 10)
        : [];
      const questions = Array.isArray(d.questions)
        ? (d.questions as { text?: unknown }[]).map(q => clean(q?.text, 160)).filter(Boolean).slice(0, 10)
        : [];
      lines = [
        d.programName ? `البرنامج: ${clean(d.programName, 160)}` : '',
        d.broadcastDate ? `موعد البث: ${clean(d.broadcastDate, 60)}` : '',
        brief.idea ? `الفكرة: ${clean(brief.idea, 700)}` : '',
        brief.angle ? `الزاوية: ${clean(brief.angle, 700)}` : '',
        topics.length ? `المحاور: ${topics.join(' | ')}` : '',
        questions.length ? `الأسئلة الحالية: ${questions.join(' | ')}` : '',
        d.introScript ? `مقدمة المقدم: ${clean(d.introScript, 900)}` : '',
      ];
      break;
    }
    case 'bulletin': {
      if (!moduleAllowed(actor, 'bulletins') || !actor.can('bulletins.view')) return null;
      row = db.getRow('bulletins', ref.id);
      if (!row || row.deleted || row.d?.deletedAt) return null;
      const d = row.d as Record<string, unknown>;
      if (!stationBindingVisible(actor, d.stationId as string | undefined, settings) || !canRead(actor, 'bulletins', d, lookup) || flagged(d)) {
        return null;
      }
      title = clean(d.title, 180) || 'نشرة بدون عنوان';
      const stories = db.listBulletinStories(ref.id)
        .filter(item => {
          if (item.deleted || item.d?.bulletinId !== ref.id || item.d?.deletedAt || flagged(item.d) ||
              !canRead(actor, 'bulletinStories', item.d, lookup) || !stationBindingVisible(actor, item.d.stationId, settings)) return false;
          if (!item.d.newsId) return true;
          const article = db.getRow('news', String(item.d.newsId));
          return access.canRead('news', article) && !flagged(article.d) && !isUnderEmbargo(article.d);
        })
        .slice(0, 20);
      lines = [
        d.status ? `الحالة: ${clean(d.status, 40)}` : '',
        d.airTime ? `موعد البث: ${clean(d.airTime, 40)}` : '',
        d.durationMinutes ? `المدة المعتمدة: ${String(d.durationMinutes)} دقيقة` : '',
        stories.length
          ? `فقرات النشرة (${stories.length}): ${stories.map((s, i) => `${i + 1}. ${clean(s.d?.title, 100)}`).join(' | ')}`
          : '',
      ];
      break;
    }
    case 'task': {
      if (!moduleAllowed(actor, 'tasks')) return null;
      row = db.getRow('tasks', ref.id);
      if (!row || row.deleted || row.d?.deletedAt) return null;
      const d = row.d as Record<string, unknown>;
      if (!stationBindingVisible(actor, d.stationId as string | undefined, settings) || !canRead(actor, 'tasks', d, lookup) || flagged(d)) {
        return null;
      }
      title = clean(d.title, 180) || 'مهمة بدون عنوان';
      lines = [
        d.status ? `الحالة: ${clean(d.status, 40)}` : '',
        d.priority ? `الأولوية: ${clean(d.priority, 40)}` : '',
        d.dueDate ? `الاستحقاق: ${clean(d.dueDate, 40)}` : '',
        d.description ? `الوصف: ${clean(d.description, 2200)}` : '',
      ];
      break;
    }
    case 'wire': {
      if (!moduleAllowed(actor, 'news')) return null;
      row = db.getRow('wires', ref.id);
      if (!access.canRead('wires', row)) return null;
      const d = row.d as Record<string, unknown>;
      if (flagged(d)) return null;
      title = clean(d.title, 180) || 'برقية بدون عنوان';
      lines = [
        d.sourceName ? `المصدر: ${clean(d.sourceName, 140)}` : '',
        d.publishedAt ? `التاريخ: ${clean(d.publishedAt, 60)}` : '',
        d.summary ? `النص: ${clean(d.summary, 3000)}` : '',
      ];
      break;
    }
    case 'handover': {
      if (!actor.can('handover.view')) return null;
      row = db.getRow('shiftHandovers', ref.id);
      if (!row || row.deleted || row.d?.deletedAt) return null;
      const d = row.d as ShiftHandover;
      if (!handoverVisible(db, actor, d)) return null;
      title = clean(d.title, 180) || 'تسليم وردية';
      lines = [
        `الوردية المستلمة: ${clean(d.recipientDate, 20)} · ${clean(d.recipientShift, 20)}`,
        d.note ? `الملاحظات: ${clean(d.note, 2600)}` : '',
      ];
      break;
    }
  }

  const text = lines.filter(Boolean).join('\n').slice(0, 4200);
  if (!text) return null;
  const label = kindLabels[ref.kind];
  const revisionHash = createHash('sha256').update(JSON.stringify([ref.kind, ref.id, row.v, title, text])).digest('hex');
  return { kind: ref.kind, id: ref.id, version: row.v, label, title, text, revisionHash };
}
