import { useContext, useState } from 'react';
import { AssistantEntryContext } from '../aiWorkspace/AssistantEntry';
import { AssistantScenes } from './AiNarration';
import { ArrowDown, ArrowUp, Copy, Download, Plus, Trash2 } from 'lucide-react';
import { storyboardPlan, sceneKinds, subtitles, timeline, type Project, type Shot } from './project';
import { PlanReview } from './DataPanel';
import { download } from './transport';
import { confirmDialog } from '../../services/dialogs';
import { EditorialSources } from './EditorialSources';
import { alternatives } from './starters';
import { MapEditor } from './MapEditor';
import { SourceFiles } from './SourceFiles';
import { PhotoEditor, PhotoPicker } from './PhotoEditor';
import { ImagePlus } from 'lucide-react';

type Props = { p: Project; update: (patch: Partial<Project>, historyKey?: string) => void; seek: (t: number) => void; time: number; onRead:(busy:boolean)=>void; opened:number };

export function Scenes({ p, update, seek, time, onRead, opened }: Props) {
  const storyboard = p.storyboard ?? { text: '', source: '', kind: 'event' as const };
  const { text, source, kind } = storyboard;
  function stage(patch: Partial<typeof storyboard>) {
    update({ storyboard: { ...storyboard, ...patch } });
  }
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ base: Project; draft: Project }>();
  const assistant = useContext(AssistantEntryContext);
  const items = timeline(p);
  const index = Math.min(items.length - 1, items.filter(s => time >= s.end).length);
  const shots = items.map(item => item.shot);
  const selected = shots[index];
  const [showOptions,setShowOptions] = useState(false);
  const [photoMode,setPhotoMode] = useState<{index:number;opened:number;insert:boolean}>();
  const picking = photoMode?.index===index && photoMode.opened===opened;
  async function switchKind(kind:Shot['kind']) {
    if (kind==='photo') { setPhotoMode({index,opened,insert:false}); return; }
    setPhotoMode(undefined);
    if (selected.photo && !await confirmDialog({ title:'إزالة صورة المشهد؟',message:'تغيير النوع سيزيل الصورة من هذا المشهد فقط.',
      confirmLabel:'تغيير النوع',cancelLabel:'إلغاء',focusCancel:true })) return;
    edit({kind,photo:undefined});
  }
  const options = showOptions ? alternatives(p,selected) : [];
  const total = (list: Shot[]) => list.reduce((n,s) => n + s.seconds, 0);
  function apply(list: Shot[], target: number, patch: Partial<Project> = {}, move = true, historyKey?: string) {
    const duration = total(list);
    if (duration < 6 || duration > 90 || !Number.isInteger(duration) || list.length > 24) {
      setError('اجعل المدة الإجمالية بين ٦ و٩٠ ثانية كاملة، وبحد أقصى ٢٤ مشهدًا.'); return;
    }
    setError('');
    update({ shots: list, duration, ...patch }, historyKey);
    if (move) seek(total(list.slice(0,target)) + list[target].seconds / 2);
  }
  function edit(patch: Partial<Shot>) {
    const key = Object.keys(patch)[0];
    const historyKey = ['heading', 'text', 'caption'].includes(key) ? 'scene.' + index + '.' + key : undefined;
    apply(shots.map((s,i) => i === index ? { ...s, ...patch } : s), index, {}, patch.seconds !== undefined, historyKey);
  }
  function shift(next: number) {
    const list = [...shots];
    list.splice(next, 0, ...list.splice(index,1));
    apply(list,next);
  }
  async function propose() {
    if (text.trim() && !await confirmDialog({title:'نسخ النص إلى مسودة المساعد؟',
      message:'تحقّق من حق مشاركة النص واحذف المواد السرّية قبل المتابعة. راجع المسودة في المساعد قبل الإرسال.',
      confirmLabel:'نسخ إلى المسودة', cancelLabel:'العودة', focusCancel:true})) return;
    const prompt = [
      'أعد مسودة فيديو عربي مدته ' + p.duration + ' ثانية. قسّم الفكرة إلى مشاهد قصيرة دون اختلاق حقائق أو أرقام.',
      'أعد حتى ' + Math.min(12,p.duration) + ' سطرًا فقط دون ترقيم أو تنسيق، كل سطر على هيئة نوع | عنوان قصير | نص المشهد | الثواني.',
      'ابدأ بافتتاح ثم استخدم الأنواع المناسبة من محطة زمنية، اقتباس، رقم بارز، ختام. لا تنسب اقتباسًا من عندك.',
      'لا تتجاوز ٣٠٠ حرف في السطر. اجعل المدد ثواني كاملة موجبة مجموعها ' + p.duration + '.',
      'الفكرة: ' + p.prompt, text.trim(),
    ].join('\n');
    window.dispatchEvent(new CustomEvent('madar:open-unified-assistant', { detail: { text: prompt } }));
  }
  async function replaceText(next: string, origin = '', valid?: () => boolean) {
    if (text.trim() && !await confirmDialog({ title: 'استبدال النص الجاري تحضيره؟', message: 'لن تتغيّر مشاهد الفيديو حتى تعتمد النص الجديد.',
      confirmLabel: 'استبدال النص', cancelLabel: 'إلغاء', focusCancel: true })) return;
    if (valid && !valid()) throw Error('تغيّرت المادة أو صلاحيات الوصول. أعد الاختيار.');
    stage({ text: next, source: origin });
  }
  function importText() {
    try {
      setReview({ base:p, draft:storyboardPlan(p) });
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'راجع النص.'); }
  }
  return <details className="ag-options">
    <summary>تحرير المشاهد · {index + 1} من {items.length}</summary>
    <div className="ag-body">
      <div className="ag-row">
        <button type="button" disabled={index === 0} aria-label="تقديم المشهد" onClick={() => shift(index - 1)}><ArrowUp size={16}/></button>
        <button type="button" disabled={index === items.length - 1} aria-label="تأخير المشهد" onClick={() => shift(index + 1)}><ArrowDown size={16}/></button>
        <button type="button" aria-label="نسخ المشهد" onClick={() => apply([...shots.slice(0,index+1), { ...selected }, ...shots.slice(index+1)],index+1)}><Copy size={16}/></button>
        <button type="button" aria-label="حذف المشهد" disabled={shots.length === 1} onClick={() => apply(shots.filter((_,i) => i !== index),Math.min(index,shots.length-2))}><Trash2 size={16}/></button>
        <button type="button" onClick={() => apply([...shots.slice(0,index+1), { kind: 'event', heading: '', text: '', seconds: 4 }, ...shots.slice(index+1)],index+1)}><Plus size={15}/>إضافة بعد الحالي</button>
        <button type="button" aria-expanded={picking && photoMode.insert} disabled={shots.length>=24 || p.duration>=90}
          onClick={()=>setPhotoMode(picking && photoMode.insert ? undefined : {index,opened,insert:true})}><ImagePlus size={15}/>إدراج صورة بعد الحالي</button>
      </div>
      {picking && <div className="ag-body">
        <strong>{photoMode.insert ? 'مشهد صورة جديد' : 'استخدام صورة في المشهد الحالي'}</strong>
        <PhotoPicker key={String(photoMode.insert)} onRead={onRead} attach={photo=>{
          setPhotoMode(undefined);
          if (photoMode.insert) apply([...shots.slice(0,index+1),{kind:'photo',heading:'',text:'',seconds:Math.min(4,90-p.duration),photo},...shots.slice(index+1)],index+1);
          else edit({kind:'photo',photo});
        }}/>
        <button type="button" onClick={()=>setPhotoMode(undefined)}>إلغاء اختيار الصورة</button>
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="ag-pair">
        <label>نوع المشهد<select value={picking && !photoMode.insert ? 'photo' : selected.kind} onChange={e => void switchKind(e.target.value as Shot['kind'])}>
          {Object.entries(sceneKinds).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>مدة المشهد بالثواني<input type="number" min={1} max={90} value={selected.seconds}
          onChange={e => { if (Number(e.target.value) >= 1) edit({seconds: Number(e.target.value)}); }}/></label>
      </div>
      <label>عنوان المشهد<input maxLength={96} placeholder={p.title} value={selected.heading} onChange={e => edit({ heading: e.target.value })}/></label>
      {selected.photo && <PhotoEditor key={opened+'-'+index} photo={selected.photo} still={p.motion==='still'} onRead={onRead} attach={photo=>edit({photo})}/>}
      {selected.kind === 'map' && <MapEditor key={opened+'-'+index} image={p.map} markers={selected.markers ?? []} onRead={onRead}
        bounds={p.bounds} setBounds={bounds => update({bounds})}
        attach={map => update({map})} edit={markers => edit({markers})}/>}
      {!['bars','rank','trend','map'].includes(selected.kind) && <label>نص المشهد<textarea rows={2} maxLength={300} value={selected.text} onChange={e => edit({ text: e.target.value })}/></label>}
      <label>ترجمة المشهد<input maxLength={150} value={selected.caption ?? ''} onChange={e => edit({ caption: e.target.value })}/></label>
      <details onToggle={e => setShowOptions(e.currentTarget.open)}>
        <summary>بدائل لهذا المشهد وحده</summary>
        <small>اختر رقمًا أو نصًا من المصدر نفسه. يبقى التوقيت ثابتًا وتُستبدل ترجمة هذا المشهد.</small>
        {!options.length && <p>راجع بياناتك أو أضف نصًا يحمل مرجع الفيديو نفسه.</p>}
        <div className="max-h-48 space-y-1 overflow-y-auto">
          {options.map(({label,shot},i) => <button type="button" key={i}
            className="w-full [overflow-wrap:anywhere]" onClick={async () => {
              if (!await confirmDialog({title:'استبدال المشهد ' + (index+1) + '؟',message:label,
                confirmLabel:'استبدال المشهد',cancelLabel:'العودة',focusCancel:true})) return;
              apply(shots.map((s,j) => j === index ? shot : s),index);
            }}>{sceneKinds[shot.kind]} · {label}</button>)}
        </div>
      </details>
      <div className="ag-row">
        <label className="ag-check"><input type="checkbox" checked={!!p.captions} onChange={e => update({ captions: e.target.checked })}/>إظهار الترجمة</label>
        <button type="button" onClick={() => download(new Blob([subtitles(p)], { type: 'application/x-subrip' }),p.title+'.srt')}><Download size={15}/>ترجمة SRT</button>
      </div>
      <details>
        <summary>تحويل نص أو خبر إلى مشاهد</summary>
        <div className="ag-body">
          <EditorialSources key={'sources-'+opened} choose={replaceText}/>
          <SourceFiles key={'file-'+opened} choose={replaceText} onRead={onRead}/>
          <label>الأسلوب<select value={kind} onChange={e => stage({ kind: e.target.value as typeof kind })}>
            <option value="event">تسلسل زمني</option><option value="quote">اقتباسات</option><option value="end">ملخص مصوّر</option>
          </select></label>
          <label>النص أو مسودة المساعد<textarea rows={4} maxLength={6000} placeholder="كل سطر مشهد. افصل العنوان عن النص بعلامة |" value={text} onChange={e => stage({ text: e.target.value })}/></label>
          <small>للتنويع، اكتب النوع والعنوان والنص والثواني مثل «اقتباس | مريم | أحبّ القراءة | ٥». تُوزّع المدد لتناسب {p.duration} ثانية.</small>
          {assistant && <>
            <button type="button" disabled={!text.trim() && !p.prompt.trim() || text.length > 4600} onClick={propose}>تحضير طلب للمساعد</button>
            <small>تُنسخ الفكرة والنص إلى مسودة محادثة مدار. راجع الطلب قبل الإرسال، ثم استورد الرد هنا وراجع المصدر.</small>
            <AssistantScenes onChoose={next => void replaceText(next)}/>
          </>}
          <label>مرجع النص<input maxLength={94} value={source} onChange={e => stage({ source: e.target.value })}/></label>
          <small>راجع صحة المعلومات وحقوق الاستخدام. تُستخدم السطور كما كتبتها دون طلب مدفوع.</small>
          <button type="button" disabled={!text.trim()} onClick={importText}>مراجعة المشاهد قبل الاستبدال</button>
          {review?.base === p && <PlanReview draft={review.draft} cancel={() => setReview(undefined)}
            apply={next => {
              update({ ...next, storyboard: { ...storyboard, source: next.source } });
              setReview(undefined);
              seek((next.shots?.[0].seconds ?? 1) / 2);
            }}/>}
        </div>
      </details>
    </div>
  </details>;
}
