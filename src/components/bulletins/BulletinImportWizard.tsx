import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { bulletinKindsOf, bulletinStoryChoice, bulletinStoryChoices, bulletinStoryImportChoice, bulletinStoryOptionLabel, mmss, storyTypeOf, type BulletinKind, type StoryType } from '../../shared/bulletins';
import { stationPlacementLabel, stationsOf } from '../../shared/stations';
import { BULLETIN_IMPORT_STATUSES, bulletinImportFields, bulletinImportTiming, importedStoryDuration, mapBulletinSheet, MIDDAY_BULLETIN_MAP,
  resolveBulletinImportTaskMode, resolveImportedColleague, type BulletinColumnMap, type BulletinImportField,
  type BulletinImportStatus, type BulletinImportTaskMode, type BulletinSheetRow, type BulletinReimportPlan } from '../../shared/bulletinImport';
import { FormPage } from '../common/FormPage';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { apiService } from '../../services/api';
import { readBulletinWorkbook } from '../../services/bulletinWorkbook';

const fieldLabels: Record<BulletinImportField, string> = {
  slug: 'اسم الفقرة', format: 'نوع الفقرة', editor: 'المحرر', montage: 'المونتاج', mediaUrl: 'رابط المادة',
  state: 'الحالة في الملف', programme: 'النشرة في الملف', region: 'المنطقة', headline: 'العنوان', script: 'نص المذيع', graphics: 'الجرافيكس',
  duration: 'مدة الفقرة أو المقطع (اختياري)',
};
const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-4 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const primaryButton = 'min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50';
type Options = { staff: { id: string; fullName: string; stationId?: string }[]; tasksEnabled: boolean; canImportAired: boolean;
  programmes: { id: string; title: string }[] };
type Result = { id: string; stories: number; tasks: number; completedTasks?: number };
type PreviewChoice = { skip?: boolean; type?: StoryType; storyKindId?: string; editorId?: string; montageId?: string };
const assignmentRoles = ['editor', 'montage'] as const;

async function importRequest<T>(suffix: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/v1/bulletin-import' + suffix, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'تعذر استيراد النشرة.');
  return result;
}

export function BulletinImportWizard({ defaultDate, onImported, onCancel }: {
  defaultDate: string; onImported: (result: Result) => Promise<void>; onCancel: () => void;
}) {
  const [options, setOptions] = useState<Options | null>(null);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [book, setBook] = useState<Awaited<ReturnType<typeof readBulletinWorkbook>> | null>(null);
  const [fileName, setFileName] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [showSheet, setShowSheet] = useState(false);
  const [sheetPage, setSheetPage] = useState(0);
  const [sheet, setSheet] = useState(0);
  const [rows, setRows] = useState<BulletinSheetRow[]>([]);
  const [mapping, setMapping] = useState<BulletinColumnMap>(MIDDAY_BULLETIN_MAP);
  const [firstRow, setFirstRow] = useState(5);
  const [choices, setChoices] = useState<Record<number, PreviewChoice>>({});
  const [initialTarget] = useState({ title: '', date: defaultDate, time: '12:00', minutes: 30, kind: 'MAIN' as BulletinKind, programmeId: '' });
  const [target, setTarget] = useState(initialTarget);
  const [selectedStatus, setBulletinStatus] = useState<BulletinImportStatus>('DONE');
  const bulletinStatus = options?.canImportAired ? selectedStatus : 'PLANNING';
  const [mode, setMode] = useState<BulletinImportTaskMode>('AUTO');
  const [includeVideoDurations, setIncludeVideoDurations] = useState(false);
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [comparison, setComparison] = useState<{ payload: object; plan: BulletinReimportPlan; selected: number[] }>();
  useEffect(() => {
    let active = true;
    setError('');
    void importRequest<Options>('/options').then(value => { if (active) setOptions(value); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [optionsAttempt]);
  const columns = useMemo(() => [...new Set(rows.flatMap(row => Object.keys(row.cells)))].sort((a, b) =>
    a.length - b.length || a.localeCompare(b)), [rows]);
  const preview = useMemo(() => mapBulletinSheet(rows, mapping, firstRow), [rows, mapping, firstRow]);
  const selected = preview.filter(row => !(choices[row.row]?.skip ?? (!row.values.slug && !row.values.headline || !row.values.format || /^-+$/.test(row.values.format))));
  const update = (row: number, patch: PreviewChoice) => setChoices(items => ({ ...items, [row]: { ...items[row], ...patch } }));
  async function openSheet(source: NonNullable<typeof book>, index: number) {
    setRows(await source.readSheet(index));
    setSheet(index);
    setSheetPage(0);
    setChoices({});
    setIncludeVideoDurations(false);
    setKey(crypto.randomUUID());
  }
  const perform = async (operation: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await operation(); } catch (err) { setError(err instanceof Error ? err.message : 'تعذرت العملية.'); }
    finally { setBusy(false); }
  };
  const matched = (row: typeof preview[number], role: 'editor' | 'montage') => {
    const manual = choices[row.row]?.[role === 'editor' ? 'editorId' : 'montageId'];
    return manual ?? resolveImportedColleague(row.values[role] || '', options?.staff ?? []) ?? '';
  };
  const storyCatalog = apiService.getSettings();
  const storyChoices = bulletinStoryChoices(storyCatalog);
  const typeFor = (row: typeof preview[number]) => {
    const selected = choices[row.row];
    return selected?.type ? { type: selected.type, storyKindId: selected.storyKindId } : bulletinStoryImportChoice(row.values.format, storyChoices);
  };
  const assignmentNames = selected.flatMap(row => assignmentRoles.map(role => ({
    name: row.values[role], staffId: matched(row, role),
  })));
  const matchedTaskCount = assignmentNames.filter(assignment => assignment.staffId).length;
  const unmatchedTaskCount = assignmentNames.filter(assignment => assignment.name && !assignment.staffId).length;
  const taskMode = resolveBulletinImportTaskMode(mode, bulletinStatus, options?.tasksEnabled === true);
  const taskCount = taskMode === 'none' ? 0 : matchedTaskCount;
  const stationId = apiService.getCurrentUser().stationId;
  const stationLabel = stationId ? stationPlacementLabel(stationId, stationsOf(storyCatalog)) : 'دون محطة محددة';
  const { baseSeconds, videoSeconds, withVideoSeconds, missingVideo } = bulletinImportTiming(selected.map(row => ({
    type: typeFor(row).type, script: row.values.script || '', durationSeconds: row.durationSeconds,
  })));
  const totalSeconds = includeVideoDurations ? withVideoSeconds : baseSeconds;
  const difference = totalSeconds - target.minutes * 60;
  const statusField = <label className="grid content-start gap-1">حالة النشرة عند الحفظ
    <select className={input} value={bulletinStatus} disabled={busy || !options?.canImportAired}
      aria-describedby="bulletin-import-status-hint"
      onChange={event => setBulletinStatus(event.target.value as BulletinImportStatus)}>
      {BULLETIN_IMPORT_STATUSES.filter(status => status.id !== 'DONE' || options?.canImportAired).map(status =>
        <option key={status.id} value={status.id}>{status.label}</option>)}
    </select>
    <span className="text-xs text-slate-600" id="bulletin-import-status-hint">{bulletinStatus === 'DONE'
      ? 'لتوثيق نشرة أُذيعت سابقًا. اختر «قيد الإعداد» لنشرة جديدة.'
      : 'ستُحفظ النشرة للتحرير دون تسجيل بث.'}</span>
  </label>;
  const step1DisabledReason = !rows.length ? 'اختر ملف Excel أولاً.'
    : !target.title.trim() ? 'أدخل عنوان النشرة للمتابعة.'
    : !target.date || !target.time ? 'حدد تاريخ النشرة ووقتها.'
    : !(target.minutes >= 1 && target.minutes <= 360) ? 'المدة يجب أن تكون بين 1 و360 دقيقة.'
    : '';
  const step3DisabledReason = !selected.length ? 'حدد فقرة واحدة على الأقل للاستيراد.'
    : selected.length > 150 ? 'الحد الأقصى للاستيراد هو 150 فقرة في المرة الواحدة.'
    : selected.some(row => !row.values.slug && !row.values.headline) ? 'توجد فقرة محددة بلا عنوان أو اسم فقرة.'
    : '';
  const toggleAllRows = (selectAll: boolean) => {
    setChoices(prev => {
      const next = { ...prev };
      for (const row of preview) next[row.row] = { ...next[row.row], skip: !selectAll };
      return next;
    });
  };
  const submit = () => perform(async () => {
    const rowsToImport = selected.map(row => {
      const { values } = row;
      const notes = [values.region && 'المنطقة: ' + values.region, values.state && 'الحالة في الملف: ' + values.state,
        values.programme && 'النشرة في الملف: ' + values.programme, values.graphics && 'الجرافيكس: ' + values.graphics,
        values.mediaUrl && !row.issues.includes('رابط المادة غير صالح') && 'رابط المادة: ' + values.mediaUrl]
        .filter(Boolean).join('\n');
      return { row: row.row, slug: values.headline || values.slug, script: values.script || '',
        ...typeFor(row), durationSeconds: row.durationSeconds, notes,
        ...(taskMode !== 'none' && { editorId: matched(row, 'editor') || undefined, montageId: matched(row, 'montage') || undefined }) };
    });
    const payload = { ...target, programmeId: target.programmeId || undefined,
      key, taskMode: mode, bulletinStatus, includeVideoDurations, rows: rowsToImport };
    const { plan } = await importRequest<{ plan: BulletinReimportPlan | null }>('/compare', payload);
    if (plan) {
      setComparison({ payload, plan, selected: [] });
      return;
    }
    const result = await importRequest<Result>('', payload);
    await onImported(result);
  });
  const applyChanges = () => perform(async () => {
    if (!comparison?.selected.length) return;
    const { payload, plan, selected } = comparison;
    setComparison(undefined);
    await onImported(await importRequest<Result>('', { ...payload,
      reimport: { bulletinId: plan.bulletinId, revision: plan.revision, selected },
    }));
  });
  async function cancelImport() {
    if (busy) return false;
    const dirty = !!book || selectedStatus !== 'DONE' || JSON.stringify(target) !== JSON.stringify(initialTarget);
    if (dirty && !await confirmDialog({
      title: 'إلغاء استيراد النشرة', message: 'ستُلغى اختيارات الاستيراد الحالية. يبقى ملف Excel الأصلي على جهازك.',
      confirmLabel: 'إلغاء الاستيراد', cancelLabel: 'متابعة تجهيز الملف', danger: true,
    })) return false;
    onCancel();
  }
  const content = <div className="grid gap-4 text-sm" dir="rtl">
    <p aria-live="polite">الخطوة {step} من ٣ · {['الملف والنشرة', 'مطابقة الأعمدة', 'المعاينة والحفظ'][step - 1]}</p>
    {error && (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 p-3 text-rose-800">
        <span>{error}</span>
        {!options && (
          <button type="button" className={button} onClick={() => setOptionsAttempt(n => n + 1)}>
            إعادة المحاولة
          </button>
        )}
      </div>
    )}
    {step === 1 && <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-emerald-100 text-emerald-800"><FileSpreadsheet className="size-5" aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <p className="font-bold text-slate-900">ملف Excel لإعداد النشرة</p>
            <p id="bulletin-excel-hint" className="text-slate-600">اختر ملفًا بصيغة ‎.xlsx‎، ثم حدّد ورقة العمل لمعاينة البيانات.</p>
            {fileName && <p role="status" className="mt-1 break-all font-medium text-slate-800" dir="auto">{fileName}</p>}
          </div>
          <button type="button" className={button + ' inline-flex items-center gap-2'} disabled={busy || !options}
            aria-describedby="bulletin-excel-hint" onClick={() => fileInput.current?.click()}>
            <Upload className="size-4" aria-hidden="true" />
            {fileName ? 'تغيير ملف Excel' : 'اختيار ملف Excel'}
          </button>
        </div>
        <input ref={fileInput} hidden type="file" aria-label="ملف إعداد النشرة" accept=".xlsx" disabled={busy || !options} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void perform(async () => {
            const source = await readBulletinWorkbook(file);
            const first = source.names.findIndex(name => /الظهيرة|المنتصف/.test(name));
            if (!source.names.length) throw new Error('لم نجد أوراق عمل قابلة للقراءة.');
            await openSheet(source, Math.max(first, 0));
            setBook(source);
            setFileName(file.name);
          });
        }} />
      </div>
      {book && <label>ورقة العمل<select className={input} value={sheet} disabled={busy}
        onChange={event => void perform(() => openSheet(book, Number(event.target.value)))}>
        {book.names.map((name, index) => <option key={index} value={index}>{name}</option>)}
      </select></label>}
      <label>عنوان النشرة<input className={input} value={target.title} onChange={event => setTarget({ ...target, title: event.target.value })} /></label>
      <label>البرنامج<select className={input} value={target.programmeId} onChange={event => setTarget({ ...target, programmeId: event.target.value })}>
        <option value="">بدون برنامج مرتبط</option>{options?.programmes.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <label>اليوم<GregorianDateField className={input} type="date" value={target.date} onChange={event => setTarget({ ...target, date: event.target.value })} /></label>
      <label>وقت النشرة<input className={input} type="time" value={target.time} onChange={event => setTarget({ ...target, time: event.target.value })} /></label>
      <label>المدة بالدقائق<input className={input} type="number" min={1} max={360} value={target.minutes}
        onChange={event => setTarget({ ...target, minutes: event.target.valueAsNumber })} /></label>
      <label>نوع النشرة<select className={input} value={target.kind} onChange={event => setTarget({ ...target, kind: event.target.value as BulletinKind })}>
        {bulletinKindsOf(apiService.getSettings()).map(kind => <option key={kind.id} value={kind.id}>{kind.name}</option>)}
      </select></label>
      {statusField}
    </div>}
    {book && step < 3 && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="min-w-0 flex-1 break-words text-slate-700">{fileName} · {book.names[sheet]} · {rows.length} صفًا</p>
      <button type="button" className={button} onClick={() => setShowSheet(true)}>معاينة بيانات الملف</button>
    </div>}
    {step === 2 && <div className="grid gap-3 sm:grid-cols-2">
      <label>أول صف بيانات<input className={input} type="number" min={1} value={firstRow}
        onChange={event => setFirstRow(Math.max(1, event.target.valueAsNumber || 1))} /></label>
      {bulletinImportFields.map(field => <label key={field}>{fieldLabels[field]}<select className={input} value={mapping[field] || ''}
        onChange={event => {
          const column = event.target.value || undefined;
          if (field === 'duration' && !column) setIncludeVideoDurations(false);
          setMapping({ ...mapping, [field]: column });
        }}>
        <option value="">تجاهل الحقل</option>{columns.map(column => <option key={column}>{column}</option>)}
      </select></label>)}
    </div>}
    {step === 3 && <>
      <div className="grid gap-3 sm:grid-cols-2">
        {statusField}
        <div className="grid content-start gap-1">
          <label className="grid gap-1">طريقة توثيق التكليفات
            <select className={input} value={mode} disabled={busy} aria-describedby="bulletin-import-task-summary"
              onChange={event => setMode(event.target.value as BulletinImportTaskMode)}>
              <option value="AUTO">تلقائيًا حسب حالة النشرة</option>
              <option value="none">استيراد الفقرات فقط</option>
              <option value="TODO" disabled={!options?.tasksEnabled}>إنشاء تكليفات مفتوحة</option>
              <option value="COMPLETED" disabled={!options?.tasksEnabled}>توثيقها كتكليفات منجزة</option>
            </select>
          </label>
          <div id="bulletin-import-task-summary" className="grid gap-1 text-xs text-slate-700" role="status">
            <p>{taskMode === 'COMPLETED' ? `سيُسجَّل ${matchedTaskCount} إنجاز في «سجل العمل» بتاريخ ${target.date}.`
              : taskMode === 'TODO' ? `سيُنشأ ${matchedTaskCount} تكليف مفتوح. يظهر كل تكليف في «سجل العمل» بعد إتمامه.`
                : mode === 'none' ? 'سيقتصر الاستيراد على الفقرات.'
                  : options && !options.tasksEnabled ? 'صلاحياتك الحالية تتيح استيراد الفقرات فقط.'
                    : 'يوثّق الخيار التلقائي العمل المطابق في النشرات التي أُذيعت.'}</p>
            {taskMode !== 'none' && (
              <p>{matchedTaskCount} إسناد مطابق{unmatchedTaskCount > 0 && ` · ${unmatchedTaskCount} اسمًا بلا حساب مختار. حدّد الحساب في صف الفقرة لتوثيق العمل.`}</p>
            )}
          </div>
        </div>
      </div>
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" checked={includeVideoDurations} disabled={!mapping.duration || busy}
            aria-describedby="bulletin-import-duration-hint"
            onChange={event => setIncludeVideoDurations(event.target.checked)} />
          احتساب مدد الفيديو الموجودة في الملف
        </label>
        <p id="bulletin-import-duration-hint" className="text-xs text-slate-600">
          {mapping.duration
            ? <>من القراءة والفقرات اليدوية <bdi>{mmss(baseSeconds)}</bdi> · مع الفيديو <bdi>{mmss(withVideoSeconds)}</bdi></>
            : 'لاحتساب مدد الفيديو، ارجع إلى مطابقة الأعمدة وحدد عمود المدة. تُحتسب مدة قراءة المذيع من النص.'}
        </p>
        <div role="status" className="mt-1 font-medium text-amber-800">
          {!includeVideoDurations && videoSeconds > 0 && <p>ستُستبعد <bdi>{mmss(videoSeconds)}</bdi> من مدد الفيديو الموجودة في الملف.</p>}
          {missingVideo > 0 && <p>{missingVideo} من فقرات الفيديو بلا مدة صالحة. تُحتسب قراءة المذيع فقط لهذه الفقرات.</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3" role="status">
        <div>
          <strong>{target.title}</strong>
          <p>{target.date} · {target.time} · {target.minutes} دقيقة</p>
          <p>{selected.length} فقرة محددة · {preview.length - selected.length} مستبعدة</p>
        </div>
        {preview.length > 1 && (
          <div className="flex gap-2">
            <button type="button" className={button} disabled={selected.length === preview.length} onClick={() => toggleAllRows(true)}>تحديد الكل</button>
            <button type="button" className={button} disabled={selected.length === 0} onClick={() => toggleAllRows(false)}>إلغاء التحديد</button>
          </div>
        )}
      </div>
      <div className="grid max-h-[58vh] gap-2 overflow-auto">
        {preview.map(row => {
          const { type, storyKindId } = typeFor(row);
          const timing = importedStoryDuration(type, row.durationSeconds, includeVideoDurations);
          const effectiveSeconds = timing.clipSeconds ?? timing.manualSeconds;
          const video = storyTypeOf(type).clip;
          return <article key={row.row} className="grid gap-2 rounded-lg border p-3">
            <label className="flex items-center gap-2"><input type="checkbox" checked={selected.some(item => item.row === row.row)}
              onChange={event => update(row.row, { skip: !event.target.checked })} />
              الصف {row.row} · {row.values.headline || row.values.slug || 'بلا عنوان'}</label>
            <label>نوع الفقرة<select className={input} value={storyKindId || type}
              onChange={event => {
                const choice = bulletinStoryChoice(event.target.value, storyCatalog);
                if (choice) update(row.row, choice);
              }}>
              {storyChoices.map(type => <option key={type.id} value={type.id}>{bulletinStoryOptionLabel(type)}</option>)}
            </select></label>
            {effectiveSeconds !== undefined
              ? <p className="text-slate-700">المدة من الملف · {effectiveSeconds} ث</p>
              : video && <p className="text-slate-700">
                {includeVideoDurations ? 'مدة الفيديو غير محددة في الملف' : 'مدة الفيديو غير محتسبة'}
              </p>}
            {taskMode !== 'none' && assignmentRoles.map(role => <label key={role}>
              {fieldLabels[role]} {row.values[role] && `· الاسم في الملف: ${row.values[role]}`}
              <UserNameSelect className={input} value={matched(row, role)}
                onChange={event => update(row.row, { [role === 'editor' ? 'editorId' : 'montageId']: event.target.value })}>
                <option value="">بدون تكليف لهذا الدور</option>
                {options?.staff.map(person => <option key={person.id} value={person.id}>{person.fullName}</option>)}
              </UserNameSelect></label>)}
            {!!row.issues.length && <p className="text-amber-800">{row.issues.join(' · ')}</p>}
            {row.values.script && <details><summary>معاينة النص</summary><p className="whitespace-pre-wrap">{row.values.script}</p></details>}
          </article>;
        })}
      </div>
    </>}
    {(step < 3 ? step1DisabledReason : step3DisabledReason) && (
      <p className="text-xs text-slate-600">{step < 3 ? step1DisabledReason : step3DisabledReason}</p>
    )}
    <div className="flex flex-wrap items-center gap-2">
      {step === 3 && <div role="status" className="min-w-0 basis-full text-sm sm:flex-1">
        <strong>{stationLabel} · {bulletinStatus === 'DONE' ? 'تم البث' : 'قيد الإعداد'} · {selected.length} فقرة · {taskCount} تكليف</strong>
        <p>المدة التقديرية <bdi>{mmss(totalSeconds)}</bdi>
          {difference === 0 ? ' · مطابقة للمخطط' : <> · {difference > 0 ? 'زيادة' : 'نقص'} <bdi>{mmss(Math.abs(difference))}</bdi></>}
        </p>
      </div>}
      {step > 1 && <button type="button" className={button} disabled={busy} onClick={() => setStep(step - 1)}>السابق</button>}
      {step < 3 ? <button type="button" className={primaryButton}
        disabled={busy || Boolean(step1DisabledReason)}
        onClick={() => setStep(step + 1)}>التالي</button> :
        <button type="button" className={primaryButton} disabled={busy || Boolean(step3DisabledReason)}
          onClick={() => void submit()}>{busy ? 'جارٍ الحفظ…' : taskCount ? 'حفظ النشرة والتكليفات' : 'حفظ النشرة فقط'}</button>}
      <button type="button" className={button} disabled={busy} onClick={() => void cancelImport()}>إلغاء الاستيراد</button>
    </div>
    <Modal isOpen={!!comparison} onClose={() => setComparison(undefined)} title="مقارنة مع العدد المحفوظ" subtitle={target.title}>
      {comparison && <div className="space-y-3 text-sm">
        <p>العدد <bdi>{comparison.plan.bulletinId}</bdi> · {target.date} · {target.time}</p>
        <p>اختر المدد المصححة والصفوف المراد إلحاقها. تبقى النصوص والتكليفات الحالية وحالة النشرة كما هي.</p>
        {!comparison.plan.changes.length && <p role="status">لا توجد فروق في المدد أو صفوف جديدة.</p>}
        {comparison.plan.changes.map(change => <label key={change.row} className="flex min-h-11 items-center gap-2 border-b border-slate-200">
          <input type="checkbox" disabled={change.kind === 'blocked'} checked={comparison.selected.includes(change.row)}
            onChange={e => setComparison({ ...comparison, selected: e.target.checked
              ? [...comparison.selected, change.row] : comparison.selected.filter(id => id !== change.row) })} />
          {change.row} · {change.slug} · {change.kind === 'append' ? 'إلحاق فقرة' : change.kind === 'blocked'
            ? 'تحتاج مراجعة يدوية بسبب التكرار أو اختلاف النص أو حالة القصة' : `تعديل المدة من ${change.from ?? '—'} إلى ${change.to} ثانية`}
        </label>)}
        <button type="button" className={primaryButton} disabled={busy || !comparison.selected.length} onClick={() => void applyChanges()}>
          تطبيق الفروق المختارة ({comparison.selected.length})
        </button>
      </div>}
    </Modal>
    <Modal isOpen={showSheet} onClose={() => setShowSheet(false)} title="معاينة ورقة العمل" subtitle={book?.names[sheet]} maxWidth="6xl">
      <p className="mb-3 break-words text-sm text-slate-600">{fileName} · {rows.length} صفًا</p>
      <div tabIndex={0} role="region" aria-label="بيانات Excel الأصلية" className="max-h-[55dvh] overflow-auto rounded-lg border border-slate-200">
        <table className="w-full text-start text-sm">
          <thead className="sticky top-0 bg-slate-100"><tr>
            <th scope="col" className="p-2 text-start">الصف</th>
            {columns.map(column => <th scope="col" className="min-w-28 p-2 text-start" key={column}>{column}</th>)}
          </tr></thead>
          <tbody>{rows.slice(sheetPage * 15, (sheetPage + 1) * 15).map(row => <tr key={row.row} className="border-t border-slate-200 align-top">
            <th scope="row" className="p-2 text-start tabular-nums">{row.row}</th>
            {columns.map(column => <td className="max-w-xs whitespace-pre-wrap break-words p-2" key={column}>{row.cells[column] || '—'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className={button} type="button" disabled={sheetPage === 0} onClick={() => setSheetPage(sheetPage - 1)}>الصفوف السابقة</button>
        <span aria-live="polite">صفحة {sheetPage + 1} من {Math.max(1, Math.ceil(rows.length / 15))}</span>
        <button className={button} type="button" disabled={(sheetPage + 1) * 15 >= rows.length} onClick={() => setSheetPage(sheetPage + 1)}>الصفوف التالية</button>
      </div>
    </Modal>
  </div>;
  return <FormPage isOpen onClose={cancelImport} closeDisabled={busy} title="استيراد إعداد نشرة من Excel" maxWidth="5xl">{content}</FormPage>;
}
