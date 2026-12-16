import type { BackupRehearsal } from '../../shared/databaseDiagnostics';

const copyStatus = { available: 'متاح بالحجم المسجّل', missing: 'مفقود', mismatch: 'غير مطابق', unverified: 'تعذّر التحقق' };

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
        <p>فُحصت بيانات الملفات فقط. تحتاج استعادة المحتوى إلى نسخة مستقلة ومطابقة البصمات.</p>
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
      </> : <p>تعذّرت مقارنة سجل المراجعات. طابق النسختين في بيئة معزولة قبل الاستعادة.</p>}
      <p>أوقف الكتابات وأعد الفحص قبل التبديل. احتفظ بنسخة من التغييرات والملفات وحدّد من سيراجعها ويعيد إدخالها بعد الرجوع.</p>
    </section>
  </>;
}
