import type { BackupRehearsal } from '../../shared/databaseDiagnostics';
import { downloadCsv } from '../../services/csvExport';

const copyStatus = { available: 'نجحت قراءة العينة', missing: 'مفقود', mismatch: 'غير مطابق', unverified: 'تعذّر التحقق' };

export function BackupScopeReview({ rehearsal }: { rehearsal: BackupRehearsal }) {
  const { mediaScope, rollback } = rehearsal;
  const available = mediaScope?.sample.filter(item => item.status === 'available').length;
  return <>
    {mediaScope && <div className="space-y-1">
      <p>{mediaScope.bundle ? 'تشمل النسخة حزمة ملفات' : 'لقطة قاعدة فقط'} · مراجع الرفع {mediaScope.uploads} · ملفات محفوظة خارجيًا فقط {mediaScope.externalOnly}</p>
      {mediaScope.cloudReferences > 0 && <details>
        <summary className="cursor-pointer py-2 font-semibold text-amber-900">
          تحقق جزئي من الوسائط السحابية · متاح بالحجم المسجّل {available} من {mediaScope.sample.length} · إجمالي المراجع {mediaScope.cloudReferences}
        </summary>
        <p>شمل الفحص بيانات الملفات وقراءة أول 64 كيلوبايت على الأكثر لكل ملف. تبقى مطابقة بصمات المحتوى الكامل مستقلة.</p>
        <ul className="space-y-1">{mediaScope.sample.map(item =>
          <li key={item.uploadId + item.target} className="break-all"><bdi>{item.uploadId}</bdi> · {item.target === 'dropbox' ? 'Dropbox' : 'Google Drive'} · {copyStatus[item.status]}</li>)}</ul>
      </details>}
    </div>}
    <section className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
      <h4 className="font-bold">مراجعة السجلات بعد نقطة الرجوع</h4>
      {rollback ? <>
        <p>من النسخة {rollback.snapshotRevision} إلى النسخة {rollback.currentRevision} وقت الفحص · {rollback.affected.reduce((sum, row) => sum + Number(row.count), 0)} سجلًا تغيّر أو حُذف.</p>
        <ul className="max-h-36 overflow-auto">{rollback.affected.map(row =>
          <li key={row.collection}><bdi>{row.collection}</bdi> · {row.count} سجلًا منها {row.deleted} محذوفة</li>)}</ul>
        {!!rollback.records?.length && <details>
          <summary className="cursor-pointer py-2">مقارنة سجلات الأخبار والبرامج والحلقات والنشرات · {rollback.more ? 'أحدث 100' : rollback.records.length}</summary>
          <ul className="max-h-48 overflow-auto">{rollback.records.map(row => <li key={row.collection + ':' + row.id}>
            <bdi>{row.collection} / {row.id}</bdi> · في النسخة {row.beforeRev === undefined ? 'غير موجود' : row.beforeDeleted ? 'محذوف' : row.beforeRev}
            {' '}· الآن {row.deleted ? 'محذوف' : row.rev} · <bdi>{row.changedAt}</bdi>
          </li>)}</ul>
          <button type="button" className="min-h-11 font-bold underline" onClick={() => downloadCsv('rollback-' + rollback.snapshotRevision, [
            ['المجموعة','المعرّف','نسخة الرجوع','وضع الرجوع','آخر نسخة','الوضع الحالي','التاريخ','قرار التسوية','المسؤول'],
            ...(rollback.records ?? []).map(row => [row.collection, row.id, row.beforeRev ?? '', row.beforeRev === undefined ? 'غير موجود' : row.beforeDeleted ? 'محذوف' : 'موجود',
              row.rev, row.deleted ? 'محذوف' : 'موجود', row.changedAt, '', '']),
          ])}>تنزيل سجل التسوية المعروض</button>
        </details>}
      </> : <p>تعذّرت مقارنة سجل المراجعات. طابق النسختين في بيئة معزولة قبل الاستعادة.</p>}
      <p>أوقف الكتابات وأعد الفحص قبل التبديل. احتفظ بنسخة من التغييرات والملفات وحدّد من سيراجعها ويعيد إدخالها بعد الرجوع.</p>
    </section>
  </>;
}
