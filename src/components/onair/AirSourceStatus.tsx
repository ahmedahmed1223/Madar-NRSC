import { useUiStyle } from '../../hooks/useUiStyle';

export function AirSourceStatus({ connected, control, local, tone = 'light' }: { connected?: boolean; control?: boolean; local?: boolean; tone?: 'light' | 'dark' }) {
  const { isClassic } = useUiStyle();
  const controlLabel = control ? local ? 'على هذا الجهاز' : connected ? 'متاح لك' : 'معلّق حتى عودة الاتصال' : 'متابعة فقط';
  if (isClassic) {
    return <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      <div className="flex gap-2"><dt>المصدر</dt><dd className="font-bold">{local ? 'حزمة الهواء المحلية' : 'خادم مدار'}</dd></div>
      <div className="flex gap-2"><dt>الاتصال</dt><dd className="font-bold">{local ? 'تشغيل محلي' : connected ? 'متصل' : 'منقطع · آخر حالة معروفة'}</dd></div>
      <div className="flex gap-2"><dt>التحكم</dt><dd className="font-bold">{controlLabel}</dd></div>
    </dl>;
  }

  const isDark = tone === 'dark';
  const baseChip = isDark
    ? 'inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-[#102026] px-3 py-1.5 text-xs'
    : 'inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-slate-50 px-3 py-1.5 text-xs';
  const connChip = isDark
    ? baseChip
    : connected
      ? 'inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs'
      : 'inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs';
  const ctrlChip = isDark
    ? baseChip
    : control && connected
      ? 'inline-flex items-center gap-1.5 rounded-xl border border-blue-200/80 bg-blue-50/70 px-3 py-1.5 text-xs'
      : baseChip;
  const labelCls = isDark ? 'text-slate-300' : 'text-slate-500';
  const valueCls = isDark ? 'font-bold text-white' : 'font-bold text-slate-800';
  const connValueCls = isDark
    ? (connected ? 'font-bold text-emerald-300' : 'font-bold text-amber-300')
    : (connected ? 'font-bold text-emerald-800' : 'font-bold text-amber-800');
  const ctrlValueCls = isDark
    ? valueCls
    : (control && connected ? 'font-bold text-blue-800' : valueCls);

  return (
    <dl className="flex flex-wrap items-center gap-2">
      <div className={baseChip}>
        <dt className={labelCls}>المصدر</dt>
        <dd className={valueCls}>{local ? 'حزمة الهواء المحلية' : 'خادم مدار'}</dd>
      </div>
      <div className={connChip}>
        <dt className={labelCls}>الاتصال</dt>
        <dd className={`inline-flex items-center gap-1.5 ${connValueCls}`}>
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${connected ? (isDark ? 'bg-emerald-400' : 'bg-emerald-600') : (isDark ? 'bg-amber-400' : 'bg-amber-600')}`}
          />
          {local ? 'تشغيل محلي' : connected ? 'متصل' : 'منقطع · آخر حالة معروفة'}
        </dd>
      </div>
      <div className={ctrlChip}>
        <dt className={labelCls}>التحكم</dt>
        <dd className={ctrlValueCls}>{controlLabel}</dd>
      </div>
    </dl>
  );
}
