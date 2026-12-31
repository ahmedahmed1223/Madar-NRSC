import { lazy, Suspense, useState } from 'react';
import { Workflow } from 'lucide-react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { FilterTabs, type FilterTab } from '../common/FilterTabs';
import { TaskWorkflowSettings } from './TaskWorkflowSettings';

const HrWorkspaceView = lazy(()=>import('../../views/HrWorkspaceView'));
const AdministrativeRequestWorkflowSettings = lazy(()=>import('../requests/AdministrativeRequestsPanel').then(m=>({default:m.AdministrativeRequestWorkflowSettings})));
type Tab = 'tasks' | 'leave' | 'requests';

export function WorkflowDesigner({onOpenStepTypes,onOpenTemplates,onBeforeChange}: {
  onOpenStepTypes:()=>void; onOpenTemplates?:()=>void; onBeforeChange:()=>Promise<boolean>;
}) {
  const actor=apiService.getCurrentUser();
  const [tab,setTab]=useState<Tab>('tasks');
  const tabs: FilterTab<Tab>[]=[{id:'tasks',label:'المهام والتكليفات والمشاريع'}];
  if(RbacService.canOpenScreen(actor,'hr')) tabs.push({id:'leave',label:'الإجازات والاعتمادات'});
  if(['ADMIN','SUPER_ADMIN'].includes(actor.role)&&RbacService.hasPermission(actor,'system.settings')&&RbacService.canOpenScreen(actor,'requests')) tabs.push({id:'requests',label:'الطلبات الإدارية'});
  const active=tabs.some(t=>t.id===tab)?tab:'tasks';
  return <section aria-label="مصمم مسارات العمل" className="grid min-w-0 grid-cols-1 gap-3">
    <header className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><Workflow size={20} aria-hidden="true"/>مصمم مسارات العمل</h2>
      <p className="mt-1 text-sm text-slate-700">اضبط المسار ضمن قواعد مدار المطبّقة فعليًا. اختر النوع لمراجعة المراحل وتعديلها؛ تظل السجلات السابقة والاعتمادات محفوظة.</p>
    </header>
    <FilterTabs tabs={tabs} active={active} label="أنواع المسارات" visibleOnMobile onChange={async next=>{
      if(active!==next&&await onBeforeChange()) setTab(next);
    }}/>
    {active==='tasks'?<>
      <TaskWorkflowSettings onOpenStepTypes={onOpenStepTypes} onOpenTemplates={onOpenTemplates}/>
      {RbacService.canOpenScreen(actor,'work-projects')&&<section className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
        <h3 className="font-bold">مسارات المشاريع</h3><p className="text-sm text-slate-600">تستخدم مهام المشاريع القواعد والمراجعات أعلاه. اضبط أسماء الأعمدة وترتيبها وقالب كل مشروع في إعداداته، دون تغيير الحالات الفعلية للمهام.</p>
        <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800" onClick={()=>navigateTo.emit('/work-projects')}>فتح المشاريع وإعداداتها</button>
      </section>}
    </>:<Suspense fallback={<p role="status" className="p-3 text-sm">جارٍ تحميل إعدادات المسار…</p>}>
      {active==='leave'?<HrWorkspaceView policyOnly currentUser={actor}/>:<AdministrativeRequestWorkflowSettings currentUser={actor}/>}
    </Suspense>}
  </section>;
}
