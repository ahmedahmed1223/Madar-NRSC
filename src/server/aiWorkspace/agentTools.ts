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
import { resolveActiveRecordContext, type AiWorkspaceActiveRecordRef } from './activeRecordContext';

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

  // 1. If an active bulletin is attached or supervisor/planner asks about readiness, inspect bulletin readiness.
  if (input.activeRecord?.kind === 'bulletin' && moduleAllowed(actor, 'bulletins') && actor.can('bulletins.view')) {
    const bulletinRow = db.getRow('bulletins', input.activeRecord.id);
    const bulletin = bulletinRow && !bulletinRow.deleted && !bulletinRow.d?.deletedAt ? (bulletinRow.d as Bulletin) : undefined;
    if (bulletin) {
      const stories = db.listCollection('bulletinStories', { limit: 60 })
        .filter(row => !row.deleted && !row.d?.deletedAt && row.d?.bulletinId === bulletin.id)
        .map(row => row.d as BulletinStory);
      const news = db.listCollection('news', { limit: 200 })
        .filter(row => !row.deleted && !row.d?.deletedAt)
        .map(row => row.d as NewsItem);
      const media = db.listCollection('media', { limit: 200 })
        .filter(row => !row.deleted && !row.d?.deletedAt)
        .map(row => row.d as MediaFile);
      const settings = db.getRow('settings', 'singleton')?.d;
      const tz = stationTimeZone(settings?.defaultTimezone) || 'UTC';
      const issues = evaluateBulletinReadiness(bulletin, stories, news, media, new Date(), tz);
      const issueLines = issues.slice(0, 6).map(issue => `- [${issue.severity === 'blocker' ? 'مانع' : 'تنبيه'}] ${issue.message}`).join('\n');
      const ready = issues.every(issue => issue.severity !== 'blocker');
      results.push({
        tool: 'check_bulletin_readiness',
        title: `فحص جاهزية النشرة: ${bulletin.title}`,
        href: `/bulletins/${encodeURIComponent(bulletin.id)}`,
        text: [
          `جاهزية البث: ${ready ? 'جاهزة' : `تحتاج معالجة (${issues.length} ملاحظات)`}`,
          issueLines,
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
    const settings = db.getRow('settings', 'singleton')?.d;
    const tz = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const today = stationWall(Date.now(), tz).date;
    const mine = db.listCollection('tasks', { limit: 200 })
      .filter(row => !row.deleted && !row.d?.deletedAt && taskAssignedTo(row.d as EditorialTask, actor.user.id))
      .map(row => row.d as EditorialTask)
      .filter(task => !isTaskClosed(normalizeTaskStatus(task.status)))
      .slice(0, 8);
    if (mine.length) {
      results.push({
        tool: 'get_my_tasks_today',
        title: `مهامي المفتوحة (${today})`,
        href: '/tasks',
        text: mine.map(t => `- ${t.title} [${normalizeTaskStatus(t.status)}]${t.dueDate ? ` · استحقاق ${t.dueDate}` : ''}`).join('\n').slice(0, 1200),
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
        if (hits.items.length) {
          results.push({
            tool: 'search_authorized_evidence',
            title: `مراجع مدار ذات الصلة (${hits.items.length})`,
            text: hits.items.map(hit => `- [${hit.kind}] ${hit.title}: ${hit.excerpt} (${hit.href})`).join('\n').slice(0, 1400),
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
