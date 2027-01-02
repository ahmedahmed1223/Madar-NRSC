import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, Copy, Ellipsis, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { ApiError, apiFetch } from '../../services/http';
import type { WorkProject } from '../../shared/workProjects';
import { Modal } from '../common/Modal';

const options = {
  rename: {label:'إعادة تسمية', icon:Pencil, hint:''},
  duplicate: {label:'نسخ المشروع', icon:Copy, hint:'ستملك مشروعًا مخططًا بالإعدادات والأعمدة نفسها، دون نقل الأعضاء أو نسخ المهام والروابط.'},
  archive: {label:'أرشفة المشروع', icon:Archive, hint:'ستبقى السجلات مرتبطة بالمشروع. يمكنك إعادة فتحه لاحقًا.'},
  reopen: {label:'إعادة فتح المشروع', icon:ArchiveRestore, hint:'ستعود حالة المشروع إلى «جارٍ» ويمكنك تعديل روابطه.'},
  trash: {label:'نقل إلى السلة', icon:Trash2, hint:'سيختفي المشروع من قوائم الفريق. تبقى المهام والسجلات الأصلية كما هي، ويمكن استعادة المشروع من السلة.'},
  restore: {label:'استعادة المشروع', icon:RotateCcw, hint:'سيعود المشروع بحالته السابقة، مع روابطه الأصلية حسب صلاحية كل عضو.'},
};
type Action = keyof typeof options;
type Props = {project: WorkProject; trashed: boolean; onDone: (openId?: string) => void};

export function ProjectActions({project, trashed, onDone}: Props) {
  const [step,setStep] = useState<'menu'|Action>();
  const [name,setName] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const token = useRef('');
  useEffect(() => {
    setStep(undefined);
    setBusy(false);
    return () => { request.current?.abort(); request.current=null; };
  }, [project.id, project.revision, project.canManage, trashed]);
  if (!project.canManage || !!project.trashedAt !== trashed) return null;
  const actions: Action[] = trashed ? ['restore'] : ['rename','duplicate',project.status==='ARCHIVED'?'reopen':'archive','trash'];
  const selected = step && step !== 'menu' ? options[step] : undefined;
  const naming = step==='rename'||step==='duplicate';
  function choose(action: Action) {
    setError('');
    setName(action==='duplicate' ? ('نسخة من '+project.name).slice(0,120) : project.name);
    token.current=crypto.randomUUID();
    setStep(action);
  }
  function close() { if (!request.current) setStep(undefined); }
  async function submit() {
    if (!step || step==='menu' || request.current || (naming&&!name.trim())) return;
    const controller = new AbortController();
    request.current=controller;
    setBusy(true);
    setError('');
    try {
      const item = await apiFetch<WorkProject>('/api/v1/work-projects/'+encodeURIComponent(project.id)+'/actions',{
        method:'POST',signal:controller.signal,
        json:{action:step, revision:project.revision, idempotencyKey:token.current, ...(naming&&{name:name.trim()})},
      });
      if (controller.signal.aborted) return;
      if (!item?.id || (step!=='duplicate' && item.id!==project.id) || !!item.trashedAt!==(step==='trash')) throw Error();
      setStep(undefined);
      onDone(step==='trash' ? undefined : item.id);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && [401,403,404].includes(err.status)) {
        setStep(undefined);
        onDone();
      } else setError(err instanceof ApiError ? err.message : 'تعذّر تأكيد العملية. أعد المحاولة للتحقق من نتيجتها.');
    } finally {
      if (request.current===controller) { request.current=null; setBusy(false); }
    }
  }
  return <>
    <button type="button" aria-label={'إجراءات المشروع — '+project.name} title="إجراءات المشروع" aria-haspopup="dialog"
      aria-expanded={!!step} onClick={()=>setStep('menu')}
      className="inline-flex size-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
      <Ellipsis size={20} aria-hidden />
    </button>
    {step && createPortal(<Modal isOpen key={step} mobileSheet maxWidth="sm" onClose={close}
      title={selected?.label??'إجراءات المشروع'} subtitle={project.name}>
      {step==='menu' ? <div dir="rtl" className="grid gap-1">
        {actions.map((action,i)=>{
          const {label,icon:Icon}=options[action];
          return <button type="button" key={action} data-autofocus={i===0?'':undefined}
            className={'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-semibold hover:bg-slate-100 '+(action==='trash'?'text-red-700 dark:text-red-300':'text-slate-800')}
            onClick={()=>choose(action)}><Icon size={18} aria-hidden />{label}</button>;
        })}
      </div> : <form dir="rtl" className="space-y-4 text-sm text-slate-800" onSubmit={event=>{event.preventDefault();void submit();}}>
        {selected?.hint && <p className="leading-6">{selected.hint}</p>}
        {naming && <label className="grid gap-2 font-semibold">اسم المشروع
          <input className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 min-h-11"
            maxLength={120} required disabled={busy} value={name} onChange={e=>setName(e.target.value)} />
        </label>}
        {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy||(naming&&!name.trim())}
            className={'min-h-11 rounded-lg px-4 font-bold text-white disabled:opacity-60 '+(step==='trash'?'bg-red-700':'bg-blue-700')}>
            {busy?'جارٍ الحفظ…':'تأكيد'}
          </button>
          <button type="button" data-autofocus disabled={busy} onClick={close} className="min-h-11 rounded-lg border border-slate-300 px-4">إلغاء</button>
        </div>
      </form>}
    </Modal>,document.body)}
  </>;
}
