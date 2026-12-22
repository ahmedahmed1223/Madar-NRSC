import { SkeletonRows } from '../common/SkeletonRows';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { promptDialog } from '../../services/dialogs';
import { ApiError, apiFetch } from '../../services/http';
import { appLocale } from '../../shared/dateFormat';
import { ChildAchievementEditDialog } from './ChildAchievementEditDialog';

const title = 'إنجازات الأقسام الفرعية المباشرة';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50';
const endpoint = '/api/v1/work-log';

type Achievement = {
  id: string;
  version: number;
  employeeName: string;
  departmentName: string;
  workDate: string;
  title: string;
  status: 'approved' | 'pending';
  canApprove: boolean;
  canEdit?: boolean;
  canReturn?: boolean;
};
type Results = {
  items: Achievement[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

type Rights = { canApprove: boolean; canEdit: boolean; canReturn: boolean };

export function ChildAchievementsPanel({ online, ...rights }: Rights & { online: boolean }) {
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const panelId = useId();
  return <section aria-labelledby={labelId} className={'min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white ' + (open ? 'order-last w-full' : 'max-w-full')}>
    <h2 id={labelId} className="text-sm font-semibold">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-1 text-start text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600">
        {title}<ChevronDown size={18} aria-hidden="true" className={'shrink-0 ' + (open ? 'rotate-180' : '')} />
      </button>
    </h2>
    <div id={panelId} hidden={!open}>
      {open && (online ? <ChildAchievementsList {...rights} />
        : <p role="status" className="px-4 py-3 text-sm text-slate-700">اتصل بالإنترنت لعرض الإنجازات ومراجعتها.</p>)}
    </div>
  </section>;
}

function ChildAchievementsList({ canApprove, canEdit, canReturn }: Rights) {
  const scope = useLiveData(['users', 'roles', 'settings']);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loadState, setLoadState] = useState<{ key: string; result?: Results; error?: string }>();
  const [notice, setNotice] = useState('');
  const [decisionError, setDecisionError] = useState('');
  const [busyId, setBusyId] = useState<string>();
  const [edit, setEdit] = useState<{ key: string; item: Achievement }>();
  const inProgress = useRef(false);
  const mounted = useRef(false);
  const key = [page, refresh, scope, canApprove, canEdit, canReturn].join(':');
  const currentKey = useRef(key);
  useLayoutEffect(() => { currentKey.current = key; }, [key]);
  const active = loadState?.key === key ? loadState : undefined;
  const results = active?.result;
  const visibleEdit = canEdit && edit?.key === key ? edit : undefined;
  useEffect(() => {
    if (edit && !visibleEdit) {
      setEdit(undefined);
      setDecisionError('تغيّر نطاق الصلاحيات. أُغلقت نافذة التعديل؛ تحقّق من حالة الإنجاز في القائمة.');
    }
  }, [edit, visibleEdit]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiFetch<Results>(endpoint + '/child-achievements?page=' + page, { signal, cache: 'no-store' })
      .then(result => {
        if (!Array.isArray(result?.items) || !result.pagination) throw new Error('Unexpected response');
        if (!signal.aborted) setLoadState({ key, result });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
        setLoadState({ key, error: denied ? 'عرض هذه الإنجازات غير متاح ضمن صلاحيات حسابك.'
          : 'تعذّر تحميل إنجازات الأقسام الفرعية.' });
      });
    return () => controller.abort();
  }, [key, page]);

  const review = async (item: Achievement, status: 'approved' | 'returned') => {
    const approving = status === 'approved';
    if (!(approving ? canApprove && item.canApprove : canReturn && item.canReturn)
      || item.status !== 'pending' || inProgress.current || visibleEdit) return;
    inProgress.current = true;
    setNotice('');
    setDecisionError('');
    try {
      const reason = await promptDialog({
        title: approving ? 'اعتماد إنجاز القسم الفرعي' : 'إرجاع إنجاز القسم الفرعي',
        message: (approving ? 'سيُعتمد «' : 'سيُعاد «') + item.title + '» للموظف «' + item.employeeName + '». سيُحفظ السبب مع اسمك في سجل التدقيق.',
        label: approving ? 'سبب الاعتماد' : 'سبب الإرجاع',
        placeholder: approving ? 'مثال: غياب مدير القسم الفرعي' : 'مثال: يلزم استكمال وصف الإنجاز',
        required: true,
        multiline: true,
        confirmLabel: approving ? 'تأكيد الاعتماد' : 'تأكيد الإرجاع',
      });
      if (!mounted.current || reason === null) return;
      if (currentKey.current !== key) {
        setDecisionError('تغيّرت القائمة أثناء المراجعة. راجع الإنجاز قبل اتخاذ القرار.');
        return;
      }
      const note = reason.trim();
      if (!note || note.length > 2000) {
        setDecisionError('أدخل سببًا لا يتجاوز 2000 حرف.');
        return;
      }
      setBusyId(item.id);
      const response = await apiFetch<{ success: boolean }>(
        endpoint + '/entries/' + encodeURIComponent(item.id) + '/review',
        { method: 'POST', json: { status, version: item.version, note } },
      );
      if (!response?.success) throw new Error('Unconfirmed approval');
      if (mounted.current) {
        if (currentKey.current === key) setNotice(approving ? 'تم اعتماد الإنجاز.' : 'تم إرجاع الإنجاز.');
        setRefresh(value => value + 1);
      }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) {
        setDecisionError(error.status === 409 ? 'تغيّر الإنجاز أو اتُّخذ قرار بشأنه. تُحدّث القائمة الآن.'
          : 'هذا الإجراء غير متاح ضمن صلاحيات حسابك. تُحدّث القائمة الآن.');
      } else {
        setDecisionError(error instanceof ApiError && error.status === 400 ? error.message
          : 'تعذّر تأكيد نتيجة المراجعة. تُحدّث القائمة للتحقق قبل المحاولة مجددًا.');
      }
      setRefresh(value => value + 1);
    } finally {
      inProgress.current = false;
      if (mounted.current) setBusyId(undefined);
    }
  };

  const setResultPage = (next: number) => {
    setDecisionError('');
    setNotice('');
    setPage(next);
  };
  const fmt = new Intl.NumberFormat(appLocale());

  return <div className="grid min-w-0 gap-3 p-4" aria-busy={!active || !!busyId}>
    <p className="text-sm leading-6 text-slate-700">
      {canApprove || canEdit || canReturn ? 'تعرض هذه القائمة الإنجازات المعتمدة وما يُتاح لك مراجعته في الأقسام الفرعية المباشرة. تظهر الإجراءات المسموحة بجوار كل إنجاز.'
        : 'تعرض هذه القائمة الإنجازات المعتمدة للأقسام الفرعية المباشرة فقط.'}
    </p>
    {notice && <p role="status" className="text-sm font-semibold text-emerald-800">{notice}</p>}
    {decisionError && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{decisionError}</p>}
    {!active && <SkeletonRows showLabel label="جارٍ تحميل إنجازات الأقسام الفرعية…" />}
    {active?.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-800">
      <span>{active.error}</span>
      <button type="button" className={button} onClick={() => setRefresh(value => value + 1)}>إعادة المحاولة</button>
    </div>}
    {results && <>
      {!results.items.length && <p className="rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-700">لا توجد إنجازات متاحة للعرض في الأقسام الفرعية المباشرة.</p>}
      {!!results.items.length && <ul className="min-w-0 divide-y divide-slate-200 border-y border-slate-200">
        {results.items.map(item => <li key={item.id} className="flex min-w-0 flex-wrap items-start justify-between gap-x-5 gap-y-2 py-3">
          <div className="min-w-0 flex-[1_1_16rem]">
            <h3 className="break-words text-sm font-bold text-slate-900">{item.title}</h3>
            <p className="mt-1 flex flex-wrap gap-x-2 text-xs leading-5 text-slate-700">
              <span className="[overflow-wrap:anywhere]">{item.employeeName}</span><span className="[overflow-wrap:anywhere]">{item.departmentName}</span>
              <time dateTime={item.workDate} className="tabular-nums">{item.workDate}</time>
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={'rounded-md px-2 py-1 text-xs font-semibold ' + (item.status === 'approved'
              ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')}>
              {item.status === 'approved' ? 'معتمد' : 'بانتظار الاعتماد'}
            </span>
            {canApprove && item.canApprove && item.status === 'pending' && <button type="button"
              disabled={!!busyId}
              onClick={() => void review(item, 'approved')}
              className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
              aria-label="اعتماد الإنجاز" aria-description={item.title}>
              اعتماد الإنجاز
            </button>}
            {canEdit && item.canEdit && <button type="button" className={button} disabled={!!busyId}
              aria-description={item.title} onClick={() => {
                if (inProgress.current || currentKey.current !== key) return;
                setNotice('');
                setDecisionError('');
                setEdit({ key, item });
              }}>تعديل الإنجاز</button>}
            {canReturn && item.canReturn && item.status === 'pending' && <button type="button" className={button} disabled={!!busyId}
              aria-description={item.title} onClick={() => void review(item, 'returned')}>إرجاع الإنجاز</button>}
          </div>
        </li>)}
      </ul>}
      {results.pagination.totalPages > 1 && <nav aria-label="صفحات إنجازات الأقسام الفرعية" className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!!busyId || results.pagination.page <= 1}
          onClick={() => setResultPage(results.pagination.page - 1)}>السابق</button>
        <p className="tabular-nums">{fmt.format(results.pagination.page)} من {fmt.format(results.pagination.totalPages)}</p>
        <button type="button" className={button} disabled={!!busyId || results.pagination.page >= results.pagination.totalPages}
          onClick={() => setResultPage(results.pagination.page + 1)}>التالي</button>
      </nav>}
    </>}
    {visibleEdit && <ChildAchievementEditDialog
      path={endpoint + '/child-achievements/' + encodeURIComponent(visibleEdit.item.id) + '/edit'}
      title={visibleEdit.item.title} version={visibleEdit.item.version} wasApproved={visibleEdit.item.status === 'approved'}
      canSubmit={() => mounted.current && currentKey.current === visibleEdit.key}
      onClose={refreshList => {
        setEdit(undefined);
        if (refreshList) setRefresh(value => value + 1);
      }}
      onSaved={() => {
        setEdit(undefined);
        setNotice('حُفظ التعديل. الإنجاز بانتظار الاعتماد.');
        setRefresh(value => value + 1);
      }}
      onAccessLost={() => {
        setEdit(undefined);
        setDecisionError('هذا الإنجاز غير متاح للتعديل ضمن صلاحيات حسابك. تُحدّث القائمة الآن.');
        setRefresh(value => value + 1);
      }} />}
  </div>;
}
