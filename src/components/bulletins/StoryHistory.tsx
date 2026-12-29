import { useEffect, useMemo, useState } from 'react';
import { AiReviewBadge } from '../editor/AiHumanReview';
import { montageGraphicTextChanged, plainText, presenterNoteChanged, storyStatusName, type BulletinStory } from '../../shared/bulletins';
import type { EntityRow } from '../../shared/collections';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { confirmDialog } from '../../services/dialogs';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { EditorialReturnNote } from '../common/EditorialReturnNote';
import { Modal } from '../common/Modal';
import { SkeletonRows } from '../common/SkeletonRows';
import { wordDiff } from '../../shared/textDiff';
import { sameMediaTimeline } from '../../shared/newsMediaTimeline';

function stage(story: BulletinStory) {
  if (story.status === 'DRAFT' && story.returnNote) return 'مُعاد للتعديل';
  if (story.status === 'READY') return 'قيد المراجعة';
  if (story.status === 'APPROVED') return 'جاهز للهواء';
  return storyStatusName(story.status);
}

interface Props {
  bulletinId: string;
  storyId: string;
  allowRestore: boolean;
  onClose: () => void;
  onRestored: (row: EntityRow) => void;
}

interface StoryVersions {
  current: EntityRow;
  versions: { version: number; data: BulletinStory; changedByName?: string; changedAt: string }[];
  canRestore: boolean;
}

const changedGroups: [string, (keyof BulletinStory)[]][] = [
  ['العنوان', ['slug']], ['نص المذيع', ['script']], ['المذيع', ['anchorName']],
  ['الحالة', ['status', 'floated', 'killed', 'editorialFlagId']],
  ['الاعتماد', ['approvals', 'approvedById']], ['الإرجاع', ['returnNote', 'returnedById']],
  ['النوع', ['type', 'storyKindId']], ['الترتيب', ['rank']],
  ['الفيديو', ['clipMediaId', 'clipUrl', 'mediaReview']], ['المدة', ['clipSeconds', 'manualSeconds']],
  ['المونتاج', ['mediaTimeline']],
  ['نص الجرافيك للمونتاج', ['montageGraphicText']],
  ['الجرافيك', ['graphics', 'ografCue', 'approvedOgraf', 'approvedOgrafUsage', 'ografInstances']],
  ['ملاحظة للمذيع', ['presenterNote']], ['ملاحظات المخرج', ['directorNotes']], ['الضيف', ['remoteGuest']],
  ['المصادر', ['newsId', 'newsUpdatedAt', 'wireId', 'knowledgeRefs']], ['الحقول المخصصة', ['customFieldValues']],
];

function storyChanges(before: BulletinStory, after: BulletinStory) {
  return changedGroups.filter(([, fields]) => fields.some(key =>
    key === 'mediaTimeline' ? !sameMediaTimeline(before.mediaTimeline, after.mediaTimeline) :
    key === 'montageGraphicText' ? montageGraphicTextChanged(before, after) :
    key === 'presenterNote' ? presenterNoteChanged(before, after) :
    JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)
  )).map(([label]) => label);
}

function StoryTimeline({ record, selection, onSelect, disabled }: {
  record: StoryVersions; selection: string; onSelect: (key: string) => void; disabled: boolean;
}) {
  const rows = useMemo(() => {
    const snapshots = [{ version: record.current.v, data: record.current.d as BulletinStory }, ...record.versions];
    return snapshots.map(({ version, data }, index) => {
      // History stores the editor who replaced this row, not the author of its contents.
      const previous = record.versions[index];
      const edit = previous?.version === version - 1 ? previous : undefined;
      return {
        key: index ? String(version) : 'current', version, data,
        at: edit?.changedAt ?? data.updatedAt, editor: edit?.changedByName,
        changes: edit ? storyChanges(edit.data, data) : [],
      };
    });
  }, [record]);
  return <ol aria-label="التسلسل الزمني لنسخ القصة" className="min-w-0 max-h-[31dvh] overflow-y-auto overscroll-contain p-1 md:max-h-[55dvh]">
    {rows.map(row => {
      const active = selection === row.key;
      return <li key={row.key} className="relative ms-1.5 border-s border-slate-300 ps-3 pb-2 last:pb-0">
        <span aria-hidden="true" className={`absolute top-4 -start-1.5 size-3 rounded-full border-2 ${active ? 'border-blue-700 bg-blue-600' : 'border-slate-300 bg-white'}`} />
        <button type="button" disabled={disabled} aria-pressed={active} onClick={() => onSelect(row.key)}
          className={`grid min-h-11 w-full gap-1 rounded-xl border p-2.5 text-start text-xs [overflow-wrap:anywhere] motion-safe:transition-colors ${active
            ? 'border-blue-600 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
          <span className="flex flex-wrap items-baseline justify-between gap-1">
            <strong>{row.key === 'current' ? `النسخة الحالية (${row.version})` : `النسخة ${row.version}`}</strong>
            <span>{stage(row.data)}</span>
          </span>
          {row.editor && <bdi>{row.editor}</bdi>}
          {row.at && <time dateTime={row.at} className="tabular-nums">{new Date(row.at).toLocaleString(appLocale(), zoneOptions())}</time>}
          {row.changes.length > 0 && <span>تغيّر {row.changes.join('، ')}</span>}
        </button>
      </li>;
    })}
  </ol>;
}

function StoryComparison({ before, current }: { before: BulletinStory; current: BulletinStory }) {
  const changes = storyChanges(before, current);
  const [expanded, setExpanded] = useState(false);
  return <div className="space-y-2 border-t border-slate-200 pt-2 text-sm">
    <p>{changes.length ? 'الفروق مع النسخة الحالية في ' + changes.join('، ') : 'لا فرق في الحقول المعروضة.'}</p>
    {presenterNoteChanged(before, current) && <section>
      <h4 className="font-semibold">ملاحظة المذيع في النسخة الحالية</h4>
      <p dir="auto" className="break-words">{current.presenterNote || 'لا توجد ملاحظة للمذيع في النسخة الحالية.'}</p>
    </section>}
    {montageGraphicTextChanged(before, current) && <section>
      <h4 className="font-semibold">نص الجرافيك للمونتاج في النسخة الحالية</h4>
      <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{current.montageGraphicText || 'لا يوجد نص للمونتاج في النسخة الحالية.'}</p>
    </section>}
    {(before.slug !== current.slug || plainText(before.script) !== plainText(current.script)) &&
      <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3 font-bold text-blue-700">مقارنة النص بالنسخة الحالية</summary>
        {expanded && <>
          <p className="text-xs text-slate-600">النص المشطوب حُذف، والنص المسطّر أُضيف في النسخة الحالية.</p>
          {(['slug', 'script'] as const).map(key => {
            const oldText = key === 'slug' ? before.slug : plainText(before.script);
            const newText = key === 'slug' ? current.slug : plainText(current.script);
            if (oldText === newText) return null;
            return <div key={key} className="mt-2">
              <h4 className="font-semibold">{key === 'slug' ? 'العنوان' : 'نص المذيع'}</h4>
              <p className="leading-loose">{wordDiff(oldText || '', newText || '').map((run, i) =>
                run.kind === 'same' ? <span key={i}>{run.text} </span>
                  : run.kind === 'add' ? <ins key={i} className="rounded bg-emerald-100 text-emerald-900">{run.text} </ins>
                  : <del key={i} className="rounded bg-rose-100 text-rose-900">{run.text} </del>)}</p>
            </div>;
          })}
        </>}
      </details>}
  </div>;
}

export function StoryHistory({ bulletinId, storyId, allowRestore, onClose, onRestored }: Props) {
  const url = `/api/v1/bulletins/${encodeURIComponent(bulletinId)}/stories/${encodeURIComponent(storyId)}/history`;
  const [record, setRecord] = useState<StoryVersions>();
  const [selection, setSelection] = useState('current');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setRecord(undefined); setError(''); setSelection('current');
    apiFetch<{ data: StoryVersions }>(url, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setRecord(result.data); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'تعذر تحميل سجل النسخ'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [url, reload]);

  const selected = record?.versions.find(entry => String(entry.version) === selection);
  const preview: BulletinStory | undefined = selected?.data ?? record?.current.d;

  const restore = async () => {
    if (!record?.canRestore || !allowRestore || !selected || saving || loading) return;
    setSaving(true); setError('');
    try {
      if (!await confirmDialog({ title: 'استعادة نسخة كمسودة', message: 'ستُستعاد القصة بتوقيتات المونتاج الخاصة بهذه النسخة وتحتاج إلى اعتماد تحريري جديد. يبقى ترتيب القصة محفوظاً.', confirmLabel: 'استعادة المسودة' })) return;
      const result = await apiFetch<{ data: EntityRow }>(`${url}/restore`, { method: 'POST', json: { version: selected.version, baseV: record.current.v } });
      void dataStore.pull();
      onRestored(result.data);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذرت استعادة المسودة');
    } finally { setSaving(false); }
  };

  return <Modal isOpen onClose={saving ? () => {} : onClose} title="سجل نسخ قصة النشرة" maxWidth="4xl">
    <div className="space-y-3">
      {loading && <SkeletonRows showLabel label="جارٍ تحميل النسخ…" />}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {preview && record && <div className="grid min-w-0 items-start gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <StoryTimeline record={record} selection={selection} onSelect={setSelection} disabled={saving || loading} />
        <section key={selection} className="min-w-0 space-y-2 rounded-xl border border-slate-200 p-3 [overflow-wrap:anywhere]">
          <p role="status" className="text-xs font-semibold text-slate-600">{selected ? `معاينة النسخة ${selected.version}` : 'النسخة الحالية المحفوظة'}</p>
          {!record.versions.length && <p className="text-sm text-slate-600">تظهر النسخ السابقة بعد أول تعديل محفوظ.</p>}
          <h3 className="font-semibold break-words">{preview.slug}</h3>
          {preview.writerName && <p className="text-xs text-slate-600">كاتب القصة <bdi>{preview.writerName}</bdi></p>}
          <AiReviewBadge item={preview} />
          <p className="text-sm text-slate-600">{stage(preview)} · ترتيب {preview.rank}</p>
          {preview.status === 'DRAFT' && preview.returnNote && <EditorialReturnNote note={preview.returnNote} reviewer={preview.returnedByName} at={preview.returnedAt} />}
          <p className="max-h-64 overflow-auto whitespace-pre-wrap break-words">{plainText(preview.script || '') || 'لا نص في هذه النسخة.'}</p>
          {preview.presenterNote && <section>
            <h4 className="text-sm font-semibold">ملاحظة للمذيع</h4>
            <p dir="auto" className="break-words">{preview.presenterNote}</p>
          </section>}
          {preview.montageGraphicText && <section>
            <h4 className="text-sm font-semibold">نص الجرافيك للمونتاج</h4>
            <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{preview.montageGraphicText}</p>
          </section>}
          {selected && <StoryComparison before={selected.data} current={record.current.d} />}
        </section>
      </div>}
      {record?.canRestore && !allowRestore && <p className="text-sm text-amber-800">احفظ تعديلاتك الحالية أو استبعدها قبل استعادة نسخة سابقة.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={loading || saving} onClick={() => setReload(value => value + 1)} className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold">تحديث السجل</button>
        {record?.canRestore && selected && <button type="button" disabled={saving || loading || !allowRestore} onClick={() => void restore()} className="min-h-11 rounded-lg bg-blue-700 px-3 font-semibold text-white disabled:opacity-50">استعادة كمسودة</button>}
      </div>
    </div>
  </Modal>;
}
