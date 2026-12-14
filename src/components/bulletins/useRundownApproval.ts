import { useEffect, useRef, useState } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { confirmDialog } from '../../services/dialogs';
import {
  approvalStepName, isApprover, nextApprovalStep, storyError,
  type Bulletin, type BulletinActor, type BulletinStory,
} from '../../shared/bulletins';

interface ApprovalFailure { id: string; title: string; reason: string }
interface ApprovalResult { approved: number; next: number; failures: ApprovalFailure[] }
type GetLock = (id: string) => { userName?: string } | undefined;

export function approvalUnavailable(story: BulletinStory, bulletin: Bulletin, actor: BulletinActor, lockOf: GetLock) {
  if (story.killed) return 'القصة مستبعدة من النشرة';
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

  useEffect(() => {
    setSelection(new Set());
    setResult(undefined);
  }, [bulletinId]);

  const select = (ids: string[], enabled: boolean) => setSelection(previous => {
    const next = new Set(previous);
    for (const id of ids) {
      if (enabled) next.add(id);
      else next.delete(id);
    }
    return next;
  });

  async function approve(stories: BulletinStory[], bulletin: Bulletin, actor: BulletinActor, lockOf: GetLock, scope: 'all' | 'selected') {
    if (active.current || !stories.length) return;
    active.current = true;
    setBusy(true);
    try {
      const snapshots = stories.map(story => ({
        story, reason: approvalUnavailable(story, bulletin, actor, lockOf),
        stepId: nextApprovalStep(bulletin, story)?.id,
        base: dataStore.confirmedRow('bulletinStories', story.id),
      }));
      const plan = snapshots.flatMap(({ story, reason, base, stepId }) =>
        !reason && base && stepId ? [{ story, base, stepId }] : []);
      const failures = snapshots.filter(item => item.reason || !item.base || !item.stepId).map(item => ({
        id: item.story.id, title: item.story.slug, reason: item.reason || 'انتظر تأكيد آخر حفظ للقصة',
      }));
      if (!navigator.onLine) {
        setResult({ approved: 0, next: 0, failures: stories.map(story => ({ id: story.id, title: story.slug, reason: 'يتطلب الاعتماد اتصالًا بالخادم' })) });
        return;
      }
      if (!plan.length) {
        setResult({ approved: 0, next: 0, failures });
        return;
      }
      const accepted = await confirmDialog({
        title: scope === 'all' ? 'اعتماد كل القصص الجاهزة' : 'اعتماد القصص المحددة',
        message: [
          'سيُسجّل اعتمادك الحالي لـ' + plan.length + ' من القصص في هذه النشرة.',
          plan.slice(0, 6).map(item => item.story.slug).join('، ') + (plan.length > 6 ? '…' : ''),
          ...(failures.length ? [failures.length + ' من القصص لن تُعتمد. تظهر أسبابها بعد التنفيذ.'] : []),
        ].join('\n'),
        confirmLabel: scope === 'all' ? 'اعتماد الكل' : 'اعتماد المحدد',
      });
      if (!accepted) return;
      setResult(undefined);
      let approved = 0;
      let next = 0;
      const done: string[] = [];
      // Keep each outcome independent and keep the reviewed revision for every story.
      for (const { story, base, stepId } of plan) {
        try {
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
