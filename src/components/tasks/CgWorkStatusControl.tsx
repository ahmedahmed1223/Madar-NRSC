import { useEffect, useId, useState } from 'react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { dataStore } from '../../services/dataStore';
import { approveCgWorkTask, reopenCgWorkTask } from '../../services/cgWork';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { departmentsOf } from '../../shared/departments';
import { normalizeTaskStatus } from '../../shared/taskWorkflow';
import { cgWorkDecision } from '../../shared/workLogScope';
import { TASK_STATUS_OPTIONS } from '../../services/taskBoard';
import type { EditorialTask, User } from '../../types';

interface Props {
  task: EditorialTask;
  user: User;
  disabled?: boolean;
  expectedVersion?: number;
  onSaved?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onDecisionPending?: (pending: boolean) => void;
}

export function CgWorkStatusControl({ task, user, disabled, expectedVersion, onSaved, onBusyChange, onDecisionPending }: Props) {
  const id = useId();
  const [selected, setSelected] = useState<'current' | 'approve' | 'reopen'>('current');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const settings = apiService.getSettings();
  const decision = cgWorkDecision({ user, can: key => RbacService.hasPermission(user, key) },
    task, departmentsOf(settings), settings);
  const status = normalizeTaskStatus(task.status);
  const label = TASK_STATUS_OPTIONS.find(option => option.value === status)?.label || status;
  const visibleVersion = expectedVersion ?? dataStore.confirmedRow('tasks', task.id)?.v;
  const actionLabel = decision === 'approve' ? 'اعتماد الإنجاز' : 'إعادة للمراجعة';
  const hasSelection = selected === decision;
  useEffect(() => {
    onDecisionPending?.(hasSelection);
    return () => onDecisionPending?.(false);
  }, [hasSelection, onDecisionPending]);

  async function applyStatus() {
    if (!decision || selected !== decision || working || disabled) return;
    const row = dataStore.confirmedRow('tasks', task.id);
    const version = visibleVersion;
    if (!version || row?.v !== version || normalizeTaskStatus(row.d?.status) !== status) {
      setError('تغيّرت حالة الإنجاز. حدّث المهمة قبل إعادة المحاولة.');
      return;
    }
    setWorking(true);
    onBusyChange?.(true);
    setError('');
    try {
      if (decision === 'reopen') {
        const reason = await promptDialog({ title: 'إعادة إنجاز الجرافيك للمراجعة', label: 'سبب الإعادة',
          multiline: true, required: true, confirmLabel: 'إعادة للمراجعة' });
        if (!reason?.trim()) return;
        if (reason.trim().length > 1000) { setError('يمكن كتابة سبب الإعادة في 1000 حرف.'); return; }
        await reopenCgWorkTask(task.id, version, reason.trim());
      } else {
        if (!await confirmDialog({ title: 'اعتماد إنجاز الجرافيك',
          message: `سيُسجّل «${task.title}» إنجازًا لصاحب المهمة.`, confirmLabel: 'اعتماد الإنجاز' })) return;
        await approveCgWorkTask(task.id, version);
      }
      setSelected('current');
      notify({ type: 'success', message: decision === 'reopen' ? 'أُعيد إنجاز الجرافيك للمراجعة.' : 'اعتُمد إنجاز الجرافيك.' });
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر تغيير حالة إنجاز الجرافيك.');
    } finally { setWorking(false); onBusyChange?.(false); }
  }

  return <div className="min-w-0 space-y-1.5 text-sm">
    {decision ? <>
      <label htmlFor={id} className="block text-xs font-bold text-slate-700">حالة إنجاز الجرافيك</label>
      <div className="flex flex-wrap gap-2">
        <select id={id} value={hasSelection ? selected : 'current'} disabled={working || disabled}
          onChange={event => { setError(''); setSelected(event.target.value === decision ? decision : 'current'); }}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm">
          <option value="current">{label}</option>
          <option value={decision}>{actionLabel}</option>
        </select>
        <button type="button" disabled={disabled || working || selected !== decision} onClick={() => void applyStatus()}
          className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50">
          {working ? 'جارٍ الحفظ…' : 'تطبيق الحالة'}
        </button>
      </div>
    </> : <p className="text-slate-700"><strong>حالة الجسر</strong> · {label}</p>}
    {hasSelection && !working && <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
      <span role="status">الاختيار لم يُطبّق. الحالة الحالية {label}.</span>
      <button type="button" className="min-h-11 text-blue-700" onClick={() => { setSelected('current'); setError(''); }}>
        إلغاء اختيار الحالة
      </button>
    </div>}
    <p className="text-xs text-slate-600">{decision === 'reopen'
      ? 'الإعادة توقف احتساب الإنجاز حتى اعتماده من جديد.'
      : decision === 'approve' ? 'الاعتماد يوثّق الإنجاز في سجل عمل الموظف.'
      : 'يحدّث الجسر حالة التنفيذ. تظهر إجراءات المراجعة للمشرف المخوّل عندما يصبح الإنجاز جاهزًا.'}</p>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
  </div>;
}
