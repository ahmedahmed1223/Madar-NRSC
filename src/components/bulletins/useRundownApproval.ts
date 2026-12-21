import { useEffect, useRef, useState } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import {
  approvalStepName, isApprover, nextApprovalStep, storyError,
  type Bulletin, type BulletinActor, type BulletinStory,
} from '../../shared/bulletins';

interface ApprovalFailure { id: string; title: string; reason: string }
interface ApprovalResult { approved: number; next: number; failures: ApprovalFailure[] }
type GetLock = (id: string) => { userName?: string } | undefined;
export const approvalLabels = { visible: 'اعتماد الظاهر', timed: 'اعتماد ضمن التوقيت', all: 'اعتماد الكل', selected: 'اعتماد المحدد' };
export type ApprovalScope = keyof typeof approvalLabels;
interface ServerScope {
  dbId: string; userId: string; bulletinV: number;
  stories: { id: string; v: number; locked: boolean; approver: boolean }[];
}

export function approvalUnavailable(story: BulletinStory, bulletin: Bulletin, actor: BulletinActor, lockOf: GetLock) {
  if (story.killed) return 'القصة مستبعدة من النشرة';
  if (story.aiAssisted) return 'افتح القصة لمراجعة النص ومصادره قبل الاعتماد';
  if (story.status !== 'READY') return story.status === 'DRAFT' ? 'أرسل المسودة للاعتماد أولًا' : 'القصة معتمدة بالفعل';
  const step = nextApprovalStep(bulletin, story);
  if (!step) return 'لا توجد خطوة اعتماد متبقية';
  if (!isApprover(bulletin, actor, story)) return 'بانتظار اعتماد: ' + approvalStepName(step, bulletin);
  const lock = lockOf(story.id);
  if (lock) return (lock.userName ? 'القصة قيد التحرير لدى ' + lock.userName : 'القصة قيد التحرير لدى زميل آخر');
  return storyError(story, apiService.getSettings(), { graphics: story.graphics, editorialFlagId: story.editorialFlagId });
}

export function useRundownApproval(bulletinId: string) {
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ApprovalResult>();
  const active = useRef(false);
  const currentBulletin = useRef<string | null>(null);

  useEffect(() => {
    currentBulletin.current = bulletinId;
    setSelection(new Set());
    setResult(undefined);
    return () => { currentBulletin.current = null; };
  }, [bulletinId]);

  const select = (ids: string[], enabled: boolean) => setSelection(previous => {
    const next = new Set(previous);
    for (const id of ids) {
      if (enabled) next.add(id);
      else next.delete(id);
    }
    return next;
  });

  async function approve(stories: BulletinStory[], visible: BulletinStory[], bulletin: Bulletin, actor: BulletinActor, lockOf: GetLock, scope: ApprovalScope) {
    if (active.current || !stories.length) return;
    active.current = true;
    setBusy(true);
    try {
      const entry = dataStore.workspaceEntryScope(actor.id);
      const bulletinV = dataStore.confirmedRow('bulletins', bulletin.id)?.v;
      const shown = new Set(visible.map(story => story.id));
      const snapshots = stories.map(story => {
        const hidden = !shown.has(story.id);
        const outside = scope === 'visible' && hidden ? 'خارج نتائج التصفية' :
          scope === 'timed' && story.floated ? 'خارج التوقيت' :
          scope === 'selected' && !selection.has(story.id) ? 'غير محددة' : '';
        const base = dataStore.confirmedRow('bulletinStories', story.id);
        const stepId = nextApprovalStep(bulletin, story)?.id;
        const reason = approvalUnavailable(story, bulletin, actor, lockOf) || outside ||
          (!base || !stepId ? 'انتظر تأكيد آخر حفظ للقصة' : '');
        return { story, reason, hidden, base, stepId, locked: !!lockOf(story.id), approver: isApprover(bulletin, actor, story) };
      });
      const plan = snapshots.flatMap(({ story, reason, base, stepId }) =>
        !reason && base && stepId ? [{ story, base, stepId }] : []);
      const failures: ApprovalFailure[] = [];
      if (!navigator.onLine) {
        setResult({ approved: 0, next: 0, failures: stories.map(story => ({ id: story.id, title: story.slug, reason: 'يتطلب الاعتماد اتصالًا بالخادم' })) });
        return;
      }
      const reviewGroup = (name: string, items: typeof snapshots) => [
        name + ' (' + items.length + ')',
        ...items.map(({ story, reason, hidden }) => [
          story.slug + ' \u2066[' + story.id + ']\u2069', story.floated && 'عائمة', hidden && 'مخفية بالتصفية', reason,
        ].filter(Boolean).join(' · ')),
      ].join('\n');
      const included = snapshots.filter(item => !item.reason);
      const excluded = snapshots.filter(item => item.reason);
      if (!plan.length) {
        setResult({ approved: 0, next: 0, failures: excluded.map(({ story, reason }) => ({ id: story.id, title: story.slug, reason })) });
        return;
      }
      const accepted = await confirmDialog({
        title: approvalLabels[scope] + ' (' + plan.length + ')',
        message: [
          'سيُسجّل اعتمادك لـ' + plan.length + ' من ' + stories.length + ' قصة، منها ' + included.filter(item => item.story.floated).length + ' عائمة.',
          reviewGroup('مشمولة ظاهرة', included.filter(item => !item.hidden)),
          reviewGroup('مشمولة مخفية بالتصفية', included.filter(item => item.hidden)),
          reviewGroup('مستبعدة من الاعتماد', excluded),
        ].join('\n\n'),
        confirmLabel: approvalLabels[scope], focusCancel: true,
      });
      if (!accepted || currentBulletin.current !== bulletinId) return;
      const retry = (reason: string) => {
        setResult({ approved: 0, next: 0, failures: plan.map(({ story }) => ({ id: story.id, title: story.slug, reason })) });
        void dataStore.pull();
      };
      let remote: ServerScope;
      try {
        remote = await apiFetch<ServerScope>('/api/v1/bulletins/' + encodeURIComponent(bulletin.id) + '/approval-scope', { cache: 'no-store' });
      } catch {
        return retry('تعذّر التحقق من النشرة وصلاحياتك على الخادم. أعد المراجعة قبل الاعتماد.');
      }
      const rows = new Map(remote.stories.map(row => [row.id, row]));
      if (currentBulletin.current !== bulletinId) return;
      if (!entry || entry !== dataStore.workspaceEntryScope(actor.id) || remote.userId !== actor.id ||
          remote.dbId !== dataStore.workspaceDatabase(actor.id) || !bulletinV || bulletinV !== remote.bulletinV ||
          bulletinV !== dataStore.confirmedRow('bulletins', bulletin.id)?.v || rows.size !== snapshots.length ||
          snapshots.some(({ story, base, locked, approver }) => {
            const row = rows.get(story.id);
            return !base || !row || row.v !== base.v || row.locked !== locked || row.approver !== approver ||
              dataStore.confirmedRow('bulletinStories', story.id)?.v !== base.v;
          })) return retry('تغيّر نطاق الاعتماد أو قفل إحدى القصص. راجع النشرة وأكّد من جديد.');
      setResult(undefined);
      let approved = 0;
      let next = 0;
      const done: string[] = [];
      // Keep each outcome independent and keep the reviewed revision for every story.
      for (const { story, base, stepId } of plan) {
        if (currentBulletin.current !== bulletinId || entry !== dataStore.workspaceEntryScope(actor.id)) return;
        try {
          if (apiService.getForeignLock(story.id, 'bulletinStories')) throw new Error('قُفلت القصة أثناء الاعتماد. راجعها من جديد.');
          const current = dataStore.confirmedRow('bulletinStories', story.id);
          if (!current || current.v !== base.v) throw new Error('تغيّرت القصة بعد المراجعة. راجع نسختها الحالية.');
          const updatedBulletin = apiService.getBulletins().find(item => item.id === bulletin.id);
          const currentStep = nextApprovalStep(updatedBulletin, current.d as BulletinStory);
          if (!updatedBulletin || currentStep?.id !== stepId || updatedBulletin.editorId !== bulletin.editorId ||
              JSON.stringify(updatedBulletin.approvalSteps) !== JSON.stringify(bulletin.approvalSteps)) throw new Error('تغيّر مسار الاعتماد. راجع الخطوة الحالية.');
          if (!navigator.onLine) throw new Error('انقطع الاتصال قبل إرسال هذه القصة');
          apiService.saveBulletinStory({ id: story.id, bulletinId: bulletin.id, status: 'APPROVED' }, base);
          const outcome = await dataStore.awaitWrite('bulletinStories', story.id);
          if (!outcome.ok) throw new Error(outcome.message || (outcome.pending ? 'بانتظار تأكيد الخادم' : 'تعذر اعتماد القصة'));
          const row = dataStore.confirmedRow('bulletinStories', story.id)?.d as BulletinStory | undefined;
          if (!row?.approvals?.some(entry => entry.stepId === stepId && entry.byId === actor.id)) {
            throw new Error('لم يؤكد الخادم تسجيل توقيعك لهذه الخطوة');
          }
          if (row.status === 'APPROVED') approved++;
          else next++;
          done.push(story.id);
        } catch (error) {
          failures.push({ id: story.id, title: story.slug, reason: error instanceof Error ? error.message : 'تعذر اعتماد القصة' });
        }
      }
      select(done, false);
      setResult({ approved, next, failures });
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return { selection, select, busy, result, approve, clearResult: () => setResult(undefined) };
}
