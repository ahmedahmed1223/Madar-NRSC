import { evaluateBulletinReadiness } from '../../shared/bulletinReadiness';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import { taskAssignedTo } from '../../shared/assignedWork';
import { stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { isTaskClosed, normalizeTaskStatus } from '../../shared/taskWorkflow';
import type { AiWorkspaceAgentId } from '../../shared/aiWorkspaceAgents';
import type { EditorialTask, MediaFile, NewsItem } from '../../types';
import type { AuthContext } from '../auth';
import type { NewsroomDatabase } from '../db';
import { moduleAllowed } from '../moduleAccess';
import { handoverVisible } from '../shiftHandovers';
import { searchStudioEvidence } from '../studioEvidenceRouter';
import { flagged, resolveActiveRecordContext, type AiWorkspaceActiveRecordRef } from './activeRecordContext';
import { canRead, stationBindingVisible } from '../policy';
import { isUnderEmbargo } from '../../shared/newsWorkflow';
import { redactEditorialExcerpt } from '../../shared/aiStudioGovernance';
import { SINGLETON_ID, type CollectionName, type EntityRow } from '../../shared/collections';

export interface HydratedToolResult {
  tool: string;
  title: string;
  text: string;
  href?: string;
}

/**
 * Strictly read-only, RBAC-enforced newsroom tools hydrated inside the request
 * transaction so every byte sent to a model appears in disclosureReview().
 */
export function hydrateAgentToolContext(
  db: NewsroomDatabase,
  actor: AuthContext,
  input: {
    activeRecord?: AiWorkspaceActiveRecordRef;
    agentId?: AiWorkspaceAgentId;
    query: string;
    useTools: boolean;
  },
): HydratedToolResult[] {
  if (!input.useTools && !input.agentId) return [];
  const results: HydratedToolResult[] = [];
  const q = input.query.trim();
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' && id === SINGLETON_ID ? settings : db.getRow(collection, id)?.d;
  const allowed = (collection: CollectionName, row: EntityRow) => !row.deleted && row.d && !row.d.deletedAt &&
    !flagged(row.d) && !isUnderEmbargo(row.d) && stationBindingVisible(actor, row.d.stationId, settings) &&
    canRead(actor, collection, row.d, lookup);

  // 1. If an active bulletin is attached or supervisor/planner asks about readiness, inspect bulletin readiness.
  if (input.activeRecord?.kind === 'bulletin' && moduleAllowed(actor, 'bulletins') && actor.can('bulletins.view')) {
    const bulletinRow = db.getRow('bulletins', input.activeRecord.id);
    const bulletin = bulletinRow && allowed('bulletins', bulletinRow) ? (bulletinRow.d as Bulletin) : undefined;
    if (bulletin) {
      const relevant = db.listBulletinStories(bulletin.id).filter(row => !row.deleted && !row.d?.deletedAt);
      const stories = relevant
        .slice(0, 200)
        .filter(row => allowed('bulletinStories', row))
        .map(row => row.d as BulletinStory);
      const related = (collection: 'news' | 'media', ids: Set<string>) =>
        moduleAllowed(actor, collection) ? [...ids].flatMap(id => {
          const row = db.getRow(collection, id);
          return row && allowed(collection, row) ? [row.d] : [];
        }) : [];
      const newsIds = new Set(stories.flatMap(s => s.newsId ? [s.newsId] : []));
      const clipIds = new Set(stories.flatMap(s => s.clipMediaId ? [s.clipMediaId] : []));
      const news = related('news', newsIds) as NewsItem[];
      const media = related('media', clipIds) as MediaFile[];
      if (stories.length !== relevant.length || news.length !== newsIds.size || media.length !== clipIds.size) {
        return [{ tool: 'check_bulletin_readiness', title: 'فحص جاهزية النشرة', text: 'تعذّر التحقق من الجاهزية كاملة. راجع النشرة مباشرة.' }];
      }
      const tz = stationTimeZone(settings?.defaultTimezone) || 'UTC';
      const issues = evaluateBulletinReadiness(bulletin, stories, news, media, new Date(), tz);
      const issueLines = issues.slice(0, 6).map(issue => `- [${issue.severity === 'blocker' ? 'مانع' : 'تنبيه'}] ${issue.message}`).join('\n');
      const ready = issues.every(issue => issue.severity !== 'blocker');
      results.push({
        tool: 'check_bulletin_readiness',
        title: `فحص جاهزية النشرة: ${redactEditorialExcerpt(bulletin.title)}`,
        href: `/bulletins/${encodeURIComponent(bulletin.id)}`,
        text: [
          `جاهزية البث: ${ready ? 'جاهزة' : `تحتاج معالجة (${issues.length} ملاحظات)`}`,
          redactEditorialExcerpt(issueLines),
        ].filter(Boolean).join('\n').slice(0, 1200),
      });
    }
  }

  // 2. If user/supervisor asks about tasks/workload or uses supervisor-reports agent, include today's assigned tasks.
  if (
    (input.agentId === 'supervisor-reports' || /مهام|مهمة|اليوم|تأخير|انتظار/.test(q)) &&
    moduleAllowed(actor, 'tasks') &&
    actor.can('tasks.view')
  ) {
    const tz = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const today = stationWall(Date.now(), tz).date;
    const mine = db.listCollection('tasks', { limit: 200 })
      .filter(row => allowed('tasks', row) && taskAssignedTo(row.d as EditorialTask, actor.user.id))
      .map(row => row.d as EditorialTask)
      .filter(task => !isTaskClosed(normalizeTaskStatus(task.status)))
      .slice(0, 8);
    if (mine.length) {
      results.push({
        tool: 'get_my_tasks_today',
        title: `مهامي المفتوحة (${today})`,
        href: '/tasks',
        text: mine.map(t => `- ${redactEditorialExcerpt(t.title)} [${normalizeTaskStatus(t.status)}]${t.dueDate ? ` · استحقاق ${t.dueDate}` : ''}`).join('\n').slice(0, 1200),
      });
    }
  }

  // 3. If researcher/archivist/planner runs with a topical query or active record, gather authorized evidence hits.
  if (
    results.length < 2 &&
    (input.agentId === 'researcher' || input.agentId === 'archivist' || input.useTools) &&
    q.length >= 3 &&
    (actor.can('news.view') || actor.can('episodes.view'))
  ) {
    const workspace = actor.can('episodes.view') && !actor.can('news.view') ? 'programmes' : 'newsroom';
    const searchQuery = q.split(/\s+/).filter(w => w.length >= 2).slice(0, 4).join(' ');
    if (searchQuery.length >= 2) {
      try {
        const hits = searchStudioEvidence(db, actor, workspace, undefined, searchQuery, 4);
        const eligible = hits.items.filter(hit => hit.canAttach === true && hit.kind === 'news' && hit.publishedExcerpt);
        if (eligible.length) {
          results.push({
            tool: 'search_authorized_evidence',
            title: `مراجع مدار المنشورة (${eligible.length})`,
            text: eligible.map((hit, index) => `[${index + 1}] ${hit.publishedExcerpt!.title}: ${hit.publishedExcerpt!.text.slice(0, 200)} (${hit.href})`).join('\n').slice(0, 1400),
          });
        }
      } catch {
        // Skip evidence search tool if scope/context cannot be matched.
      }
    }
  }

  // 4. If supervisor-reports or handover keyword is requested without activeRecord, include latest visible handover.
  if (
    results.length < 2 &&
    !input.activeRecord &&
    (input.agentId === 'supervisor-reports' || /تسليم|وردية|مناوبة/.test(q)) &&
    actor.can('handover.view')
  ) {
    const latest = db.listCollection('shiftHandovers', { limit: 40 })
      .filter(row => !row.deleted && !row.d?.deletedAt && row.d?.state === 'PUBLISHED' && handoverVisible(db, actor, row.d))
      .sort((a, b) => String(b.d?.publishedAt || '').localeCompare(String(a.d?.publishedAt || '')))[0];
    if (latest) {
      const resolved = resolveActiveRecordContext(db, actor, { kind: 'handover', id: latest.id });
      if (resolved) {
        results.push({
          tool: 'get_handover_facts',
          title: `أحدث تسليم وردية: ${resolved.title}`,
          href: '/roster/handover',
          text: resolved.text.slice(0, 1100),
        });
      }
    }
  }

  return results.slice(0, 2);
}
