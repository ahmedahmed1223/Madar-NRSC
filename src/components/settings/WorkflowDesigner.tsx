import { lazy, Suspense, useState } from 'react';
import { Workflow } from 'lucide-react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { FilterTabs, type FilterTab } from '../common/FilterTabs';
import { TaskWorkflowSettings } from './TaskWorkflowSettings';

const HrWorkspaceView = lazy(()=>import('../../views/HrWorkspaceView'));
type Tab = 'tasks' | 'leave';

export function WorkflowDesigner({onOpenStepTypes,onOpenTemplates,onBeforeChange}: {
  onOpenStepTypes:()=>void; onOpenTemplates?:()=>void; onBeforeChange:()=>Promise<boolean>;
}) {
  const actor=apiService.getCurrentUser();
  const [tab,setTab]=useState<Tab>('tasks');
  const tabs: FilterTab<Tab>[]=[{id:'tasks',label:'المهام والتكليفات والمشاريع'}];
  if(RbacService.canOpenScreen(actor,'hr')) tabs.push({id:'leave',label:'الإجازات والاعتمادات'});
  const active=tabs.some(t=>t.id===tab)?tab:'tasks';
  return <section aria-label="مصمم مسارات العمل" className="grid min-w-0 gap-3">
    <header className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><Workflow size={20} aria-hidden="true"/>مصمم مسارات العمل</h2>
      <p className="mt-1 text-sm text-slate-700">اضبط المسار ضمن قواعد مدار المطبّقة فعليًا. اختر النوع لمراجعة المراحل وتعديلها؛ تظل السجلات السابقة والاعتمادات محفوظة.</p>
    </header>
    <FilterTabs tabs={tabs} active={active} label="أنواع المسارات" visibleOnMobile onChange={async next=>{
      if(active!==next&&await onBeforeChange()) setTab(next);
    }}/>
    {active==='tasks'?<TaskWorkflowSettings onOpenStepTypes={onOpenStepTypes} onOpenTemplates={onOpenTemplates}/>:<Suspense fallback={<p role="status" className="p-3 text-sm">جارٍ تحميل سياسات الإجازة…</p>}><HrWorkspaceView policyOnly/></Suspense>}
  </section>;
}
