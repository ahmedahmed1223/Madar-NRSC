import { ArabicDateInput } from '../components/common/ArabicDateInput';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { matchesQuery } from '../shared/search';
import React, { useEffect, useMemo, useState } from 'react';
import { Shield, Search, X, Download } from 'lucide-react';
import { ActivityLog, AuditLog } from '../types';
import { useCollection } from '../hooks/useCollection';
import { useUiStyle } from '../hooks/useUiStyle';
import { Badge } from '../components/common/Badge';
import { FilterTabs } from '../components/common/FilterTabs';
import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { downloadCsv } from '../services/csvExport';
import { exportDocument } from '../services/documents/exportDoc';
import { filterLogRows, logUsers } from '../services/logFilters';
import { localDateString } from '../shared/dates';
import { AUDIT_ACTION_LABELS, AUDIT_CATEGORIES, auditCategory, readableAuditDetails, type AuditCategory } from '../shared/auditTrail';

/** Every action the server writes, in Arabic (shared with the server's audit trail). */
const ACTION_LABELS = AUDIT_ACTION_LABELS;
const actionName = (a: string) => ACTION_LABELS[a] || a;

/** What the action touched, in Arabic (the codes stay searchable). */
const ENTITY_LABELS: Record<string, string> = {
  AUTH: 'الدخول', USER: 'مستخدم', NEWS: 'خبر', BREAKING_NEWS: 'عاجل', EPISODE: 'حلقة', PROGRAM: 'برنامج', GUEST: 'ضيف',
  STORY: 'تغطية', TASK: 'مهمة', MEDIA: 'وسائط', MEDIA_FILE: 'ملف وسائط', MEDIA_DESTINATION: 'وجهة تخزين', BULLETIN: 'نشرة', BULLETIN_FORMAT: 'قالب نشرة', BULLETIN_STORY: 'قصة نشرة',
  MESSAGE: 'رسالة', DIARY: 'أجندة', BOOKING: 'حجز', RESOURCE: 'مورد', REQUEST: 'طلب قسم', SETTINGS: 'الإعدادات', BACKUP: 'النسخ الاحتياطي',
  BROADCAST: 'البث', ROLE: 'دور', DATABASE: 'قاعدة البيانات', STATION: 'محطة', DEPARTMENT: 'الأقسام الإدارية', PRODUCTION_CARD: 'تكليف', STORAGE: 'التخزين', WORK_LOG: 'سجل العمل',
};
const entityName = (e: string) => ENTITY_LABELS[e] || e;

// The server writes actionType/targetEntity/timestamp; older rows may use action/entityType/createdAt.
const actionOf = (log: AuditLog) => log.actionType || log.action || '';
const entityOf = (log: AuditLog) => log.targetEntity || log.entityType || '';
const categoryOf = (log: AuditLog) => auditCategory(actionOf(log), entityOf(log));
const timeOf = (log: AuditLog) => log.timestamp || log.createdAt || '';
const fullTime = (iso: string) =>
  iso ? new Date(iso).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
const SEVERITY_LABELS: Record<string, string> = { INFO: 'معلومة', WARNING: 'تحذير', SECURITY: 'أمني' };
const FIELD = 'min-h-11 px-3 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500';
const FIELD_MENU = 'min-h-11 ps-3 pe-8 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500';
const userInitials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '؟';
  return parts.length === 1 ? parts[0].slice(0, 2) : `${parts[0][0]}${parts[1][0]}`;
};

type LogTab = 'AUDIT' | 'ACTIVITY';

export const AuditLogsView: React.FC = () => {
  const { isClassic } = useUiStyle();
  const logs = useCollection(['auditLogs'], () => apiService.getAuditLogs());
  const [tab, setTab] = useState<LogTab>('AUDIT');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAction, setSelectedAction] = useState('ALL');
  const [category, setCategory] = useState<AuditCategory | 'ALL'>('ALL');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [userId, setUserId] = useState('ALL');
  const [entity, setEntity] = useState('ALL');
  const [direction, setDirection] = useState<'asc' | 'desc'>('desc');
  const [recordId, setRecordId] = useState('');
  const accountId = apiService.getCurrentUser().id;
  const filterKey = JSON.stringify(['audit-filter-v1', dataStore.workspaceDatabase(accountId), accountId]);
  const [savedFilter, setSavedFilter] = useState(() => {
    try { return sessionStorage.getItem(filterKey) || ''; } catch { return ''; }
  });
  const saveFilter = () => {
    try {
      const raw = JSON.stringify({ recordId, fromDay, toDay, entity, selectedAction, category, direction, userId, searchQuery });
      sessionStorage.setItem(filterKey, raw);
      setSavedFilter(raw);
    } catch { setSavedFilter(''); }
  };
  const restoreFilter = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(filterKey) || 'null');
      if (!saved || !Object.values(saved).every(v => typeof v === 'string')) return;
      setRecordId(saved.recordId || ''); setFromDay(saved.fromDay || ''); setToDay(saved.toDay || '');
      setEntity(saved.entity || 'ALL'); setSelectedAction(saved.selectedAction || 'ALL');
      setCategory(saved.category || 'ALL'); setDirection(saved.direction === 'asc' ? 'asc' : 'desc');
      setUserId(saved.userId || 'ALL'); setSearchQuery(saved.searchQuery || '');
    } catch { setSavedFilter(''); }
  };

  // The activity log (who did what in the newsroom) is read here and follows live changes.
  const [activity, setActivity] = useState<ActivityLog[]>(() => apiService.getActivityLogs());
  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type === 'data-changed' && evt.collections.includes('activityLogs')) setActivity(apiService.getActivityLogs());
      }),
    []
  );

  const categoryLogs = useMemo(
    () => category === 'ALL' ? logs : logs.filter(log => categoryOf(log) === category),
    [logs, category],
  );
  const filter = { fromDay, toDay, userId };
  const filteredLogs = useMemo(
    () =>
      filterLogRows(categoryLogs, filter, timeOf, (l) => l.userId, direction).filter((log) => {
        if (entity !== 'ALL' && entityOf(log) !== entity) return false;
        if (recordId.trim() && log.targetId !== recordId.trim()) return false;
        if (selectedAction !== 'ALL' && actionOf(log) !== selectedAction) return false;
        if (searchQuery.trim()) {
          return matchesQuery(searchQuery, log.userName, readableAuditDetails(log.details), entityOf(log), ENTITY_LABELS[entityOf(log)], actionOf(log), ACTION_LABELS[actionOf(log)], AUDIT_CATEGORIES[categoryOf(log)]);
        }
        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [categoryLogs, fromDay, toDay, userId, selectedAction, searchQuery, entity, direction, recordId]
  );
  const filteredActivity = useMemo(
    () =>
      filterLogRows(activity, filter, (a) => a.timestamp, (a) => a.userId, direction).filter(
        (a) => (entity === 'ALL' || a.entityType === entity) && (!searchQuery.trim() || matchesQuery(searchQuery, a.userName, a.summaryAr, a.entityTitle, a.entityType, ENTITY_LABELS[a.entityType], a.action, ACTION_LABELS[a.action]))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activity, fromDay, toDay, userId, searchQuery, entity, direction]
  );
  const resetKey = `${tab}|${fromDay}|${toDay}|${userId}|${category}|${selectedAction}|${searchQuery}|${entity}|${direction}`;
  const auditPage = useIncremental(filteredLogs, 100, JSON.stringify([resetKey, recordId]));
  const activityPage = useIncremental(filteredActivity, 100, resetKey);

  const userOptions = useMemo(() => {
    const merged = [
      ...logUsers(logs || [], (l) => l.userId, (l) => l.userName),
      ...logUsers(activity, (a) => a.userId, (a) => a.userName),
    ];
    const byId = new Map(merged.map((u) => [u.id, u]));
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [logs, activity]);

  const exportCsv = () => {
    const stamp = localDateString();
    if (tab === 'AUDIT') {
      downloadCsv(`سجل-التدقيق-${stamp}.csv`, [
        // ISO time first: sortable and importable; the Arabic time stays for reading.
        ['الوقت (ISO 8601)', 'التاريخ والوقت', 'المستخدم', 'معرف المستخدم', 'الفئة', 'رمز الإجراء', 'نوع الإجراء', 'الكيان المتأثر', 'معرف الكيان', 'الخطورة', 'التفاصيل', 'عنوان IP'],
        ...filteredLogs.map((l) => [timeOf(l), fullTime(timeOf(l)), l.userName, l.userId, AUDIT_CATEGORIES[categoryOf(l)], actionOf(l), actionName(actionOf(l)), entityName(entityOf(l)), l.targetId || '', SEVERITY_LABELS[l.severity || ''] || l.severity || '', readableAuditDetails(l.details), l.ipAddress || '']),
      ]);
    } else {
      downloadCsv(`سجل-النشاط-${stamp}.csv`, [
        ['الوقت (ISO 8601)', 'التاريخ والوقت', 'المستخدم', 'معرف المستخدم', 'الإجراء', 'النوع', 'العنوان', 'الملخص'],
        ...filteredActivity.map((a) => [a.timestamp, fullTime(a.timestamp), a.userName, a.userId, actionName(a.action), entityName(a.entityType), a.entityTitle, a.summaryAr]),
      ]);
    }
  };


  const getActionBadge = (action: string) => {
    switch (action) {
      case 'PUBLISH':
        return <Badge variant="success" size="sm">نشر</Badge>;
      case 'STATUS_CHANGE':
        return <Badge variant="purple" size="sm">تغيير حالة تحريرية</Badge>;
      case 'CREATE':
        return <Badge variant="primary" size="sm">إنشاء جديد</Badge>;
      case 'UPDATE':
        return <Badge variant="default" size="sm">تعديل بيانات</Badge>;
      case 'DELETE':
        return <Badge variant="danger" size="sm">حذف</Badge>;
      case 'LOGIN':
        return <Badge variant="info" size="sm">تسجيل دخول</Badge>;
      default:
        return <Badge variant="default" size="sm">{actionName(action)}</Badge>;
    }
  };

  const hasActiveFilters = searchQuery.trim() !== '' || selectedAction !== 'ALL' || (tab === 'AUDIT' && (category !== 'ALL' || !!recordId)) || !!fromDay || !!toDay || userId !== 'ALL' || entity !== 'ALL' || direction === 'asc';

  const handleResetFilters = () => {
    setRecordId('');
    setSearchQuery('');
    setSelectedAction('ALL');
    setCategory('ALL');
    setFromDay('');
    setToDay('');
    setUserId('ALL');
    setEntity('ALL');
    setDirection('desc');
  };
  const entities = [...new Set(tab === 'AUDIT' ? categoryLogs.map(entityOf) : activity.map(item => item.entityType))]
    .filter(Boolean).sort((a, b) => entityName(a).localeCompare(entityName(b), 'ar'));
  const shownCount = tab === 'AUDIT' ? filteredLogs.length : filteredActivity.length;
  const printLog = () => {
    const title = tab === 'AUDIT' ? 'سجل التدقيق' : 'سجل النشاط';
    const subtitle = [
      'عدد السجلات ' + shownCount, fromDay && 'من ' + fromDay, toDay && 'إلى ' + toDay,
      userOptions.find(item => item.id === userId)?.name, entity !== 'ALL' && entityName(entity),
      tab === 'AUDIT' && category !== 'ALL' && AUDIT_CATEGORIES[category],
      tab === 'AUDIT' && selectedAction !== 'ALL' && actionName(selectedAction),
      searchQuery.trim() && 'بحث «' + searchQuery.trim() + '»',
    ].filter(Boolean).join(' · ');
    void exportDocument({
      title, fileName: title, subtitle, orientation: 'landscape',
      blocks: [tab === 'AUDIT' ? {
        t: 'table', head: ['التاريخ والوقت', 'المستخدم', 'الإجراء', 'العنصر', 'التفاصيل', 'عنوان IP'],
        widths: [14, 13, 15, 14, 32, 12],
        rows: filteredLogs.map(log => ({ cells: [
          fullTime(timeOf(log)), log.userName, actionName(actionOf(log)), entityName(entityOf(log)),
          [log.severity === 'SECURITY' && 'أمني', readableAuditDetails(log.details)].filter(Boolean).join(' · '), log.ipAddress || '—',
        ] })),
      } : {
        t: 'table', head: ['التاريخ والوقت', 'المستخدم', 'الإجراء', 'النوع', 'العنوان', 'الملخص'],
        widths: [14, 13, 14, 12, 19, 28],
        rows: filteredActivity.map(log => ({ cells: [
          fullTime(log.timestamp), log.userName, actionName(log.action), entityName(log.entityType), log.entityTitle, log.summaryAr,
        ] })),
      }],
    }, 'print');
  };
  const totalCount = tab === 'AUDIT' ? categoryLogs.length : activity.length;
  const selectField = isClassic ? FIELD : FIELD_MENU;

  return (
    <div data-midone-admin="audit" className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div data-midone-admin-heading className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className={isClassic ? 'text-xl font-bold text-slate-900' : 'text-xl font-bold text-slate-900 flex items-center gap-2'}>
              <Shield className={isClassic ? 'w-5 h-5' : 'w-5 h-5 text-blue-600'} aria-hidden="true" />
              سجل التدقيق
            </h1>
            {!isClassic && (
              <div role="status" className="inline-flex items-center rounded-full border border-slate-200/90 bg-white px-2.5 py-0.5 text-xs text-slate-600 tabular-nums shadow-2xs">
                <span className="font-bold text-slate-900 me-1">{shownCount}</span> من {totalCount}
              </div>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            يكتبه الخادم ولا يُعدَّل: الدخول والنشر والاعتمادات وتغيير الحسابات والصلاحيات وعمليات رفع الملفات وتنزيلها. «سجل النشاط» يروي عمل الزملاء في المواد.
          </p>
        </div>
        <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto lg:shrink-0">
          {isClassic && (
            <div role="status" className="text-xs text-slate-600 tabular-nums">
              <span className="font-bold text-slate-900">{shownCount}</span> من {totalCount}
            </div>
          )}
          <button
            type="button"
            onClick={printLog}
            disabled={shownCount === 0}
            className={isClassic
              ? 'no-print inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50'
              : 'no-print inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border border-slate-200/90 bg-white text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-50'}
          >
            طباعة السجل
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={shownCount === 0}
            className={isClassic
              ? 'inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50'
              : 'inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-bold text-white shadow-2xs disabled:opacity-50'}
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            تصدير CSV
          </button>
        </div>
      </div>

      {isClassic ? (
        <>
          <FilterTabs<LogTab>
            label="نوع السجل"
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'AUDIT', label: 'سجل التدقيق', count: filteredLogs.length, tone: 'blue' },
              { id: 'ACTIVITY', label: 'سجل النشاط', count: filteredActivity.length, tone: 'slate' },
            ]}
          />
          {tab === 'AUDIT' && (
            <FilterTabs<AuditCategory | 'ALL'>
              label="فئة التدقيق"
              active={category}
              onChange={(value) => {
                setCategory(value);
                setSelectedAction('ALL');
                setEntity('ALL');
              }}
              tabs={[
                { id: 'ALL', label: 'جميع الفئات' },
                ...(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map(id => ({ id, label: AUDIT_CATEGORIES[id] })),
              ]}
            />
          )}
        </>
      ) : (
        <div className="grid gap-3 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
          <FilterTabs<LogTab>
            label="نوع السجل"
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'AUDIT', label: 'سجل التدقيق', count: filteredLogs.length, tone: 'blue' },
              { id: 'ACTIVITY', label: 'سجل النشاط', count: filteredActivity.length, tone: 'slate' },
            ]}
          />
          {tab === 'AUDIT' && (
            <FilterTabs<AuditCategory | 'ALL'>
              label="فئة التدقيق"
              active={category}
              onChange={(value) => {
                setCategory(value);
                setSelectedAction('ALL');
                setEntity('ALL');
              }}
              tabs={[
                { id: 'ALL', label: 'جميع الفئات' },
                ...(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map(id => ({ id, label: AUDIT_CATEGORIES[id] })),
              ]}
            />
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div data-midone-admin-filter className={isClassic ? 'bg-white p-4 rounded-2xl border border-slate-200 space-y-3' : 'bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs space-y-3'}>
        <div className="flex flex-col sm:flex-row sm:items-end flex-wrap gap-3">
          {tab === 'AUDIT' && <div className="flex flex-wrap items-end gap-2 text-xs">
            <label className="grid gap-1">معرّف العنصر
              <input dir="ltr" type="search" value={recordId} onChange={event => setRecordId(event.target.value)}
                className="min-h-11 w-44 rounded-lg border border-slate-300 px-2" />
            </label>
            <button type="button" className="min-h-11 text-blue-700" onClick={saveFilter}>حفظ المرشحات للجلسة</button>
            {savedFilter && <button type="button" className="min-h-11 text-blue-700" onClick={restoreFilter}>استرجاع المرشحات</button>}
          </div>}
          <div className="relative w-full sm:flex-1 sm:min-w-64">
            <label htmlFor="audit-search-input" className="sr-only">بحث في سجل التدقيق</label>
            <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="audit-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث بالاسم أو الإجراء أو التفاصيل..."
              autoComplete="off"
              spellCheck="false"
              className="w-full min-h-11 ps-10 pe-11 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute end-0.5 top-1/2 -translate-y-1/2 min-h-10 min-w-10 inline-flex items-center justify-center text-slate-500 hover:text-slate-700 rounded-md"
                title="مسح البحث"
                aria-label="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {tab === 'AUDIT' && (
          <div>
            <label htmlFor="audit-action-filter" className="block text-2xs font-bold text-slate-600 mb-1">نوع الإجراء</label>
            <select
              id="audit-action-filter"
              value={selectedAction}
              onChange={(e) => setSelectedAction(e.target.value)}
              className={`${selectField} w-full sm:w-auto`}
            >
              <option value="ALL">جميع الإجراءات</option>
              {[...new Set(categoryLogs.map(actionOf))]
                .filter(Boolean)
                .sort((a, b) => actionName(a).localeCompare(actionName(b), 'ar'))
                .map((a) => (
                  <option key={a} value={a}>
                    {actionName(a)}
                  </option>
                ))}
            </select>
          </div>
          )}

          <div>
            <label htmlFor="audit-user-filter" className="block text-2xs font-bold text-slate-600 mb-1">المستخدم</label>
            <select id="audit-user-filter" value={userId} onChange={(e) => setUserId(e.target.value)} className={`${selectField} w-full min-w-0 sm:w-auto sm:min-w-44 sm:max-w-64`}>
              <option value="ALL">كل المستخدمين</option>
              {userOptions.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>
          <label className="grid gap-1 text-2xs font-bold text-slate-600">
            ترتيب السجلات
            <select className={selectField} value={direction} onChange={e => setDirection(e.target.value === 'asc' ? 'asc' : 'desc')}>
              <option value="desc">الأحدث أولًا</option><option value="asc">الأقدم أولًا</option>
            </select>
          </label>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap"
            >
              مسح الفلاتر
            </button>
          )}
        </div>

        <div id="audit-advanced-filters" className={isClassic ? 'flex flex-wrap items-end gap-3' : 'flex flex-wrap items-end gap-3 pt-2 border-t border-slate-100'}>
          <div>
            <label htmlFor="audit-from-day" className="block text-2xs font-bold text-slate-600 mb-1">من تاريخ</label>
            <ArabicDateInput id="audit-from-day" value={fromDay} max={toDay || undefined} onChange={(e) => setFromDay(e.target.value)} className={FIELD} dir="ltr" />
          </div>
          <div>
            <label htmlFor="audit-to-day" className="block text-2xs font-bold text-slate-600 mb-1">إلى تاريخ</label>
            <ArabicDateInput id="audit-to-day" value={toDay} min={fromDay || undefined} onChange={(e) => setToDay(e.target.value)} className={FIELD} dir="ltr" />
          </div>
          {fromDay && toDay && fromDay > toDay && (
            <p role="alert" className="basis-full text-xs font-bold text-amber-800">
              تاريخ «من» بعد تاريخ «إلى»، فلا يمكن أن تطابق أي سجلات. بدّل التاريخين أو صحّح أحدهما.
              <button type="button" onClick={() => { setFromDay(toDay); setToDay(fromDay); }} className="ms-2 underline text-blue-700">تبديل التاريخين</button>
            </p>
          )}
          <label className="grid gap-1 text-2xs font-bold text-slate-600">
            نوع السجل المرتبط
            <select className={selectField} value={entity} onChange={e => setEntity(e.target.value)}>
              <option value="ALL">كل الأنواع</option>
              {entities.map(value => <option key={value} value={value}>{entityName(value)}</option>)}
            </select>
          </label>
        </div>

        {/* Action quick tags */}
        {tab === 'AUDIT' && (
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 text-xs">
          <span className="text-2xs font-bold text-slate-600 me-1">تصفية سريعة:</span>
          {[
            { id: 'ALL', label: 'الكل' },
            { id: 'PUBLISH', label: 'نشر فوري' },
            { id: 'STATUS_CHANGE', label: 'تغيير حالة' },
            { id: 'CREATE', label: 'إنشاء' },
            { id: 'UPDATE', label: 'تعديل' },
            { id: 'DELETE', label: 'حذف' },
            { id: 'ROLE_CHANGE', label: 'تغيير دور' },
            { id: 'PERMISSION_OVERRIDE', label: 'استثناءات صلاحيات' },
            { id: 'PERMISSIONS_UPDATED', label: 'تعديل الصلاحيات' },
            { id: 'USER_SUSPEND', label: 'تجميد' },
            { id: 'ROLE_UPDATE', label: 'تعديل دور' },
          ].map((tag) => (
            <button
              key={tag.id}
              type="button"
              onClick={() => setSelectedAction(tag.id)}
              aria-pressed={selectedAction === tag.id}
              className={`min-h-11 sm:min-h-8 px-2.5 rounded-lg text-2xs font-bold transition-colors ${
                selectedAction === tag.id
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tag.label}
            </button>
          ))}
        </div>
        )}
      </div>

      {/* Audit Log Table */}
      {tab === 'AUDIT' ? (
      <div className={isClassic ? 'bg-white border border-slate-200 rounded-2xl overflow-hidden' : 'bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden'}>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="جدول سجل التدقيق (يمكن تمريره أفقياً)">
          <table className="midone-dense-table w-full text-start text-xs">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                <th className="py-3 px-4">التاريخ والوقت</th>
                <th className="py-3 px-3">المستخدم</th>
                <th className="py-3 px-3">الإجراء</th>
                <th className="py-3 px-3">العنصر</th>
                <th className="py-3 px-4">التفاصيل</th>
                <th className="py-3 px-3 whitespace-nowrap">عنوان IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-sans">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    لا توجد سجلات تطابق معايير البحث أو التصفية الحالية.
                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={handleResetFilters}
                        className="text-blue-600 hover:underline font-bold ms-2"
                      >
                        إعادة تعيين الفلاتر
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                auditPage.visible.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3 px-4 tabular-nums text-slate-500 whitespace-nowrap">
                      <bdi>{fullTime(timeOf(log))}</bdi>
                    </td>
                    <td className="py-3 px-3">
                      {isClassic ? (
                        <div className="font-bold text-slate-800 whitespace-nowrap" title={log.userId}>{log.userName}</div>
                      ) : (
                        <div className="inline-flex items-center gap-2 font-bold text-slate-800 whitespace-nowrap" title={log.userId}>
                          <span aria-hidden="true" className="w-7 h-7 rounded-full bg-slate-100 text-slate-700 text-2xs font-bold inline-flex items-center justify-center shrink-0">
                            {userInitials(log.userName)}
                          </span>
                          <span>{log.userName}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3">{getActionBadge(actionOf(log))}</td>
                    <td className="py-3 px-3 font-semibold text-slate-700">
                      <span className={isClassic ? 'bg-slate-100 px-2 py-0.5 rounded text-2xs' : 'bg-slate-100 px-2 py-0.5 rounded-md text-2xs whitespace-nowrap'}>
                        {entityName(entityOf(log))}
                      </span>
                      {log.targetId && <button type="button" dir="ltr" title="تتبّع هذا العنصر من الأقدم"
                        className="block max-w-40 truncate py-2 text-xs text-blue-700 underline"
                        onClick={() => { handleResetFilters(); setEntity(entityOf(log)); setRecordId(log.targetId!); setDirection('asc'); }}>
                        {log.targetId}
                      </button>}
                    </td>
                    <td className="py-3 px-4 text-slate-700 leading-relaxed max-w-md">
                      {log.severity === 'SECURITY' && (
                        <span className={isClassic
                          ? 'inline-block me-1.5 text-2xs font-bold px-1.5 rounded bg-rose-100 text-rose-800'
                          : 'inline-flex items-center me-1.5 text-2xs font-bold px-2 py-0.5 rounded-md border border-rose-200 bg-rose-50 text-rose-800'}>
                          أمني
                        </span>
                      )}
                      {readableAuditDetails(log.details)}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-500 text-2xs" dir="ltr">
                      {isClassic ? (
                        log.ipAddress || '—'
                      ) : (
                        <code dir="ltr" className="inline-block rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-slate-600 text-2xs">
                          {log.ipAddress || '—'}
                        </code>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <ShowMore remaining={auditPage.remaining} onMore={auditPage.showMore} onAll={auditPage.showAll} noun="سجل" className="border-t border-slate-100" />
      </div>
      ) : (
      <div className={isClassic ? 'bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs' : 'bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs'}>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="جدول سجل النشاط (يمكن تمريره أفقياً)">
          <table className="midone-dense-table w-full text-start text-xs">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                <th className="py-3 px-4">التاريخ والوقت</th>
                <th className="py-3 px-3">المستخدم</th>
                <th className="py-3 px-3">الإجراء</th>
                <th className="py-3 px-3">النوع</th>
                <th className="py-3 px-4">الملخص</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-sans">
              {filteredActivity.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-500">
                    لا يوجد نشاط يطابق معايير البحث أو التصفية الحالية.
                    {hasActiveFilters && (
                      <button type="button" onClick={handleResetFilters} className="text-blue-600 hover:underline font-bold ms-2">
                        إعادة تعيين الفلاتر
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                activityPage.visible.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3 px-4 tabular-nums text-slate-500 whitespace-nowrap"><bdi>{fullTime(a.timestamp)}</bdi></td>
                    <td className="py-3 px-3 font-bold text-slate-800">
                      {isClassic ? a.userName : (
                        <div className="inline-flex items-center gap-2 whitespace-nowrap">
                          <span aria-hidden="true" className="w-7 h-7 rounded-full bg-slate-100 text-slate-700 text-2xs font-bold inline-flex items-center justify-center shrink-0">
                            {userInitials(a.userName)}
                          </span>
                          <span>{a.userName}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3">{getActionBadge(a.action)}</td>
                    <td className="py-3 px-3 font-semibold text-slate-700">
                      <span className="bg-slate-100 px-2 py-0.5 rounded-md text-2xs whitespace-nowrap">{entityName(a.entityType)}</span>
                    </td>
                    <td className="py-3 px-4 text-slate-700 leading-relaxed max-w-md">
                      {a.summaryAr}
                      {a.entityTitle && <span className="block text-2xs text-slate-500 mt-0.5">{a.entityTitle}</span>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <ShowMore remaining={activityPage.remaining} onMore={activityPage.showMore} onAll={activityPage.showAll} noun="سجل" className="border-t border-slate-100" />
      </div>
      )}
    </div>
  );
};
