import { ArrowDown, ArrowUp, Maximize2, Pin, PinOff, RotateCcw } from 'lucide-react';
import { Modal } from '../common/Modal';
import { defaultLayout, groupWorkspaceTabs, moveTab, savedWorkspaceTabs } from '../../services/workspaceLayoutPreferences';
import { workspaceRecordKey, type WorkspaceRecord } from '../../services/workspaceRecords';
import type { useWorkspaceLayout } from '../../hooks/useWorkspaceLayout';

export type WorkspacePreferences = ReturnType<typeof useWorkspaceLayout>;
export type VisibleRecord = WorkspaceRecord & { title: string; draft?: boolean };

const action = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 aria-pressed:bg-blue-50 aria-pressed:text-blue-800';

export function WorkspaceLayoutDialog({ records, active, preferences, onClose, closeRecord }: {
  records: VisibleRecord[]; active?: string; preferences: WorkspacePreferences; onClose: () => void;
  closeRecord: (ref: WorkspaceRecord) => void;
}) {
  const { layout, update, temporary } = preferences;
  const saved = savedWorkspaceTabs(records, layout.pinned, active);
  return <Modal isOpen title="تخصيص مساحة العمل" onClose={onClose} maxWidth="xl">
    <div className="grid min-w-0 gap-4 text-sm text-slate-800">
      <p role="status" className="text-xs leading-5 text-slate-600">
        {temporary ? 'تعذّر حفظ التخطيط على الجهاز. ستبقى التغييرات لهذه الجلسة.' : 'تُطبّق اختياراتك فورًا وتُحفظ لحسابك في هذا المتصفح.'}
      </p>
      {records.length > 0 && <div className="flex flex-wrap gap-2">
        <button type="button" className={action + ' border px-3'} onClick={() => update({ order: groupWorkspaceTabs(records) })}>
          تجميع تبويبات الأخبار والنشرات والبرامج
        </button>
        <button type="button" className={action + ' border px-3'} disabled={!saved.length} onClick={() => {
          onClose();
          saved.forEach(closeRecord);
        }}>إغلاق التبويبات المحفوظة ({saved.length})</button>
        <p className="basis-full text-xs text-slate-600">تبقى المسودات والتبويبات المثبّتة مفتوحة.</p>
      </div>}
      <div className="hidden gap-3 lg:grid">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">مساحة التحرير</h3>
          <div className="flex gap-1">
            <button type="button" className={action + ' px-3'} aria-pressed={!layout.width}
              onClick={() => update({ width: 0, collapsed: false })}>تلقائي</button>
            <button type="button" className={action + ' px-3'} aria-pressed={layout.width === 100 && layout.collapsed}
              onClick={() => update({ width: 100, collapsed: true })}>
              <Maximize2 size={16} aria-hidden />توسيع
            </button>
          </div>
        </div>
        <label className="flex items-center gap-3">
          <span>عرض الصفحة</span>
          <input type="range" min={75} max={100} step={5} value={layout.width || 100} aria-label="عرض الصفحة"
            onDoubleClick={() => update({ width: 0 })} onChange={event => update({ width: Number(event.target.value) })} className="min-h-11 min-w-0 flex-1 accent-blue-700" />
          <span className="w-14 text-end tabular-nums">{layout.width ? layout.width + '%' : 'تلقائي'}</span>
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={layout.collapsed} onChange={event => update({ collapsed: event.target.checked })} />
          طي القائمة الجانبية
        </label>
      </div>
      <label className="flex items-center gap-3">
        <span>عرض التبويب</span>
        <input type="range" min={128} max={352} step={16} value={layout.tabWidth} aria-label="عرض التبويب"
          onDoubleClick={() => update({ tabWidth: defaultLayout.tabWidth })} onChange={event => update({ tabWidth: Number(event.target.value) })} className="min-h-11 min-w-0 flex-1 accent-blue-700" />
        <bdi className="tabular-nums">{layout.tabWidth} px</bdi>
      </label>
      {!!records.length && <section className="min-w-0 border-t border-slate-200 pt-3">
        <h3 className="font-bold">ترتيب التبويبات وتثبيتها</h3>
        <p className="mt-1 text-xs leading-5 text-slate-600">تظهر المثبّتة أولًا. يمكنك سحب التبويبات في الشريط ضمن مجموعتها.</p>
        <ol className="mt-2 divide-y divide-slate-200">
          {records.map((record, index) => {
            const id = workspaceRecordKey(record);
            const pinned = layout.pinned.includes(id);
            const pinLabel = pinned ? 'إلغاء تثبيت' : 'تثبيت';
            return <li key={id} className="flex min-w-0 items-center gap-1">
              <span className={'min-w-0 flex-1 [overflow-wrap:anywhere] ' + (id === active ? 'font-bold text-blue-800' : '')}>{record.title}</span>
              <button type="button" className={action} title={pinLabel} aria-label={pinLabel + ' ' + record.title} aria-pressed={pinned}
                onClick={() => update({ pinned: pinned ? layout.pinned.filter(key => key !== id) : [...layout.pinned, id] })}>
                {pinned ? <PinOff aria-hidden size={17} /> : <Pin aria-hidden size={17} />}
              </button>
              {[-1, 1].map(step => {
                const target = records[index + step];
                const label = step < 0 ? 'تقديم' : 'تأخير';
                return <button type="button" key={step} className={action} title={label} aria-label={label + ' ' + record.title}
                  disabled={!target || layout.pinned.includes(workspaceRecordKey(target)) !== pinned}
                  onClick={() => update(moveTab(records, layout, id, workspaceRecordKey(target)))}>
                  {step < 0 ? <ArrowUp aria-hidden size={17} /> : <ArrowDown aria-hidden size={17} />}
                </button>;
              })}
            </li>;
          })}
        </ol>
      </section>}
      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white py-2">
        <button type="button" className={action} onClick={() => update(defaultLayout)}><RotateCcw size={15} aria-hidden />استعادة التخطيط الافتراضي</button>
        <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-4 font-semibold text-white hover:bg-blue-800" onClick={onClose}>تم</button>
      </div>
    </div>
  </Modal>;
}
