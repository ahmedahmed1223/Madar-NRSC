import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, XCircle, Play, Loader2, AlertTriangle, ShieldCheck, RefreshCw } from 'lucide-react';
import { apiFetch } from '../services/http';
import { authClient } from '../services/authClient';
import { dataStore } from '../services/dataStore';
import { recalculateRundown, parseTimeToSeconds } from '../shared/rundown';
import { evaluatePermission, DEFAULT_ROLE_DEFINITIONS } from '../shared/rbac';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import type { RundownSegment } from '../types';

type CheckStatus = 'PENDING' | 'RUNNING' | 'PASSED' | 'WARNING' | 'FAILED';

interface LiveCheck {
  id: string;
  name: string;
  category: string;
  run: () => Promise<{ status: 'PASSED' | 'WARNING' | 'FAILED'; message: string }>;
}

interface CheckState {
  status: CheckStatus;
  message?: string;
  durationMs?: number;
}

const ok = (message: string) => ({ status: 'PASSED' as const, message });
const warn = (message: string) => ({ status: 'WARNING' as const, message });
const fail = (message: string) => ({ status: 'FAILED' as const, message });

/**
 * Live, read-only diagnostics executed against the running system.
 * Nothing here writes data, so it is safe to run in production at any time.
 * (Automated unit/integration tests live in /tests and run with `npm test`.)
 */
const CHECKS: LiveCheck[] = [
  {
    id: 'health',
    name: 'استجابة خادم التطبيق',
    category: 'البنية التحتية',
    run: async () => {
      const started = performance.now();
      const res = await apiFetch<{ status: string; version: string }>('/api/health');
      const ms = Math.round(performance.now() - started);
      return res.status === 'ok' ? ok(`الخادم يعمل (الإصدار ${res.version}) - زمن الاستجابة ${ms}ms`) : fail('استجابة غير متوقعة');
    },
  },
  {
    id: 'ready',
    name: 'جاهزية قاعدة البيانات',
    category: 'البنية التحتية',
    run: async () => {
      const res = await apiFetch<{ database: boolean }>('/api/ready');
      return res.database ? ok('قاعدة البيانات متصلة وتستجيب للاستعلامات') : fail('قاعدة البيانات غير متاحة');
    },
  },
  {
    id: 'session',
    name: 'صلاحية جلسة الدخول',
    category: 'الأمان',
    run: async () => {
      const session = await authClient.fetchSession();
      return session ? ok(`جلسة نشطة للمستخدم ${session.user.fullName} (${session.permissions.length} صلاحية فعالة)`) : fail('لا توجد جلسة نشطة');
    },
  },
  {
    id: 'csrf',
    name: 'الحماية من تزوير الطلبات (CSRF)',
    category: 'الأمان',
    run: async () => {
      // A write without the custom header must be refused by the server.
      const res = await fetch('/api/v1/data/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: [] }),
        credentials: 'same-origin',
      });
      return res.status === 403 ? ok('الخادم يرفض الطلبات المعدِّلة التي تفتقد ترويسة الحماية') : fail(`استجابة غير متوقعة: ${res.status}`);
    },
  },
  {
    id: 'sync',
    name: 'مزامنة البيانات بين المستخدمين',
    category: 'تعدد المستخدمين',
    run: async () => {
      if (!dataStore.isReady()) return fail('مخزن البيانات غير محمّل');
      const check = await dataStore.verifySync();
      if (!check) return warn('تعذّر تأكيد حساب المزامنة وقاعدة البيانات. أعد الفحص.');
      const time = (value: number) => new Date(value).toLocaleString('ar');
      const sent = check.pending ? `${check.pending} تعديل بانتظار الإرسال` : 'طابور الإرسال فارغ';
      const ack = check.lastSentAt ? 'آخر تأكيد إرسال ' + time(check.lastSentAt) : 'لا يوجد تأكيد إرسال في هذه الجلسة';
      const received = check.lastReceivedAt ? `آخر نسخة مستلمة ${check.revision} في ${time(check.lastReceivedAt)}` : 'لم تصل نسخة بعد';
      const summary = [sent, ack, received].join(' · ');
      return !check.current ? warn(summary + ` · لم يتأكد الاستقبال حتى النسخة ${check.expected}. أعد الفحص.`)
        : check.pending ? warn(summary) : ok(summary);
    },
  },
  {
    id: 'rundown',
    name: 'محرك التوقيت التراكمي للرانداون',
    category: 'البث والرانداون',
    run: async () => {
      const segs = [60, 125, 3600].map((d, i) => ({ id: `t${i}`, durationSeconds: d }) as RundownSegment);
      const out = recalculateRundown(segs);
      const valid =
        out[0].startTimeOffset === '00:00:00' &&
        out[1].startTimeOffset === out[0].endTimeOffset &&
        out[2].endTimeOffset === '01:03:05' &&
        parseTimeToSeconds(out[2].endTimeOffset) === 3785;
      return valid ? ok('بداية كل فقرة تطابق نهاية السابقة والمجموع صحيح') : fail('خطأ في حساب التوقيتات');
    },
  },
  {
    id: 'rbac',
    name: 'مصفوفة الصلاحيات',
    category: 'الأمان',
    run: async () => {
      const journalist = { role: 'JOURNALIST' as const, isActive: true };
      const valid =
        !evaluatePermission(journalist, 'news.publish', DEFAULT_ROLE_DEFINITIONS) &&
        evaluatePermission(journalist, 'news.create', DEFAULT_ROLE_DEFINITIONS) &&
        !evaluatePermission({ role: 'SUPER_ADMIN', isActive: false }, 'news.view', DEFAULT_ROLE_DEFINITIONS);
      const roles = RbacService.getRoleDefinitions().length;
      return valid ? ok(`قواعد الصلاحيات سليمة (${roles} دور معرّف على الخادم)`) : fail('قواعد الصلاحيات لا تعمل كما يجب');
    },
  },
  {
    id: 'ai',
    name: 'المساعد التحريري الذكي',
    category: 'التكاملات',
    run: async () => {
      const res = await apiFetch<{ configured: boolean; model: string; defaultProvider: string | null }>('/api/v1/ai/status');
      return res.configured ? ok(`المزوّد الافتراضي ${res.defaultProvider} بالنموذج ${res.model}`) : warn('أضف مفتاح أحد المزوّدين في بيئة الخادم');
    },
  },
];

const STATUS_STYLE: Record<CheckStatus, string> = {
  PENDING: 'bg-slate-100 text-slate-500',
  RUNNING: 'bg-blue-100 text-blue-700',
  PASSED: 'bg-emerald-100 text-emerald-700',
  WARNING: 'bg-amber-100 text-amber-800',
  FAILED: 'bg-red-100 text-red-700',
};

const STATUS_LABEL: Record<CheckStatus, string> = {
  PENDING: 'بانتظار التشغيل',
  RUNNING: 'قيد الفحص',
  PASSED: 'ناجح',
  WARNING: 'تنبيه',
  FAILED: 'فشل',
};

export const TestingView: React.FC = () => {
  const { isClassic } = useUiStyle();
  const [results, setResults] = useState<Record<string, CheckState>>(() =>
    Object.fromEntries(CHECKS.map((c) => [c.id, { status: 'PENDING' as CheckStatus }]))
  );
  const [isRunning, setIsRunning] = useState(false);

  const runCheck = useCallback(async (check: LiveCheck) => {
    setResults((prev) => ({ ...prev, [check.id]: { status: 'RUNNING' } }));
    const started = performance.now();
    let outcome: { status: 'PASSED' | 'WARNING' | 'FAILED'; message: string };
    try {
      outcome = await check.run();
    } catch (err: any) {
      outcome = fail(err?.message || 'خطأ غير متوقع');
    }
    setResults((prev) => ({
      ...prev,
      [check.id]: { ...outcome, durationMs: Math.round(performance.now() - started) },
    }));
  }, []);

  const runAll = useCallback(async () => {
    setIsRunning(true);
    for (const check of CHECKS) {
      await runCheck(check);
    }
    setIsRunning(false);
  }, [runCheck]);

  useEffect(() => {
    void runAll();
  }, [runAll]);

  const counts = Object.values(results).reduce(
    (acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }),
    {} as Record<CheckStatus, number>
  );

  const [statusFilter, setStatusFilter] = useState<'ALL' | CheckStatus>('ALL');
  const [copiedReport, setCopiedReport] = useState(false);
  const copyReport = async () => {
    const lines = CHECKS.map((c) => {
      const r = results[c.id];
      return `- [${STATUS_LABEL[r.status]}] ${c.name} (${c.category}): ${r.message || '—'}${r.durationMs !== undefined ? ` (${r.durationMs}ms)` : ''}`;
    });
    try {
      await navigator.clipboard.writeText(`تقرير فحص نظام مدار (${new Date().toLocaleString('ar')})\n${lines.join('\n')}`);
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 2500);
    } catch { /* ignore */ }
  };
  const visibleChecks = statusFilter === 'ALL' ? CHECKS : CHECKS.filter((c) => results[c.id].status === statusFilter);
  const passedCount = counts.PASSED || 0;
  const warningCount = counts.WARNING || 0;
  const failedCount = counts.FAILED || 0;
  const pendingOrRunning = (counts.RUNNING || 0) + (counts.PENDING || 0);
  const overallHealth = isRunning || pendingOrRunning > 0
    ? { label: 'جارٍ الفحص…', cls: 'border-blue-200 bg-blue-50 text-blue-700' }
    : failedCount > 0
      ? { label: `${failedCount} فشل`, cls: 'border-rose-200 bg-rose-50 text-rose-800' }
      : warningCount > 0
        ? { label: `${warningCount} تنبيه`, cls: 'border-amber-200 bg-amber-50 text-amber-800' }
        : { label: 'جميع الفحوصات ناجحة', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' };

  const infraAll = CHECKS.filter((c) => c.category === 'البنية التحتية' || c.category === 'الأمان');
  const syncAll = CHECKS.filter((c) => c.category !== 'البنية التحتية' && c.category !== 'الأمان');
  const infraVisible = visibleChecks.filter((c) => c.category === 'البنية التحتية' || c.category === 'الأمان');
  const syncVisible = visibleChecks.filter((c) => c.category !== 'البنية التحتية' && c.category !== 'الأمان');

  const renderGroupCard = (title: string, allItems: LiveCheck[], shownItems: LiveCheck[]) => {
    const groupPassed = allItems.filter((c) => results[c.id].status === 'PASSED').length;
    return (
      <section className="min-w-0 bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900">{title}</h2>
          <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-2xs font-bold text-emerald-800 tabular-nums">
            {groupPassed} / {allItems.length} ناجح
          </span>
        </div>
        <div className="divide-y divide-slate-100">
          {shownItems.length === 0 ? (
            <p className="p-4 text-xs text-slate-500">لا توجد فحوصات بهذه الحالة ضمن هذا القسم.</p>
          ) : shownItems.map((check) => {
            const r = results[check.id];
            return (
              <div key={check.id} className="p-4 flex items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {r.status === 'PASSED' && <CheckCircle2 className="w-5 h-5 text-emerald-700" />}
                  {r.status === 'WARNING' && <AlertTriangle className="w-5 h-5 text-amber-700" />}
                  {r.status === 'FAILED' && <XCircle className="w-5 h-5 text-red-600" />}
                  {(r.status === 'RUNNING' || r.status === 'PENDING') && <Loader2 className="w-5 h-5 text-slate-500 animate-spin" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-800">{check.name}</span>
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-2xs font-semibold text-slate-600">{check.category}</span>
                  </div>
                  {r.message && <p className="text-xs text-slate-600 mt-1 break-words">{r.message}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {r.durationMs !== undefined && (
                    <bdi dir="ltr" className="font-mono text-2xs text-slate-500 tabular-nums">{r.durationMs} ms</bdi>
                  )}
                  <span className={`text-2xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                  <button
                    type="button"
                    disabled={isRunning || r.status === 'RUNNING'}
                    onClick={() => void runCheck(check)}
                    aria-label={`إعادة فحص ${check.name}`}
                    title={`إعادة فحص ${check.name}`}
                    className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${r.status === 'RUNNING' ? 'animate-spin' : ''}`} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div data-midone-admin="tests" className="space-y-5 text-right" dir="rtl">
      <div data-midone-admin-heading className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-emerald-700" />
              حالة النظام
            </h1>
            {!isClassic && (
              <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-2xs font-bold ${overallHealth.cls}`}>
                {overallHealth.label}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            فحوصات فورية لاتصال الخادم وقاعدة البيانات والمزامنة، للقراءة فقط وآمنة في أي وقت.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void copyReport()}
            className={isClassic
              ? 'min-h-11 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold'
              : 'min-h-11 px-3.5 py-2 rounded-xl border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold shadow-2xs'}
          >
            {copiedReport ? 'تم نسخ التقرير' : 'نسخ التقرير'}
          </button>
          <button
            type="button"
            onClick={() => void runAll()}
            disabled={isRunning}
            className="min-h-11 flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-2xs disabled:opacity-60"
          >
            {isRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>{isRunning ? 'جارٍ فحص النظام…' : 'إعادة تشغيل الفحوصات'}</span>
          </button>
        </div>
      </div>

      {isClassic ? (
        <>
          <div className="grid grid-cols-3 gap-3">
            {(['PASSED', 'WARNING', 'FAILED'] as CheckStatus[]).map((s) => (
              <button
                type="button"
                key={s}
                aria-pressed={statusFilter === s}
                onClick={() => setStatusFilter((cur) => (cur === s ? 'ALL' : s))}
                className={`p-3 rounded-xl text-right transition-all ${STATUS_STYLE[s]} ${statusFilter === s ? 'ring-2 ring-blue-600' : 'hover:opacity-90'}`}
              >
                <div className="text-2xl font-bold font-mono">{counts[s] || 0}</div>
                <div className="text-xs font-bold">{STATUS_LABEL[s]}</div>
              </button>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100">
            {visibleChecks.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500">
                لا توجد فحوصات بهذه الحالة.{' '}
                <button type="button" onClick={() => setStatusFilter('ALL')} className="font-bold text-blue-700 hover:underline">عرض الكل</button>
              </div>
            )}
            {visibleChecks.map((check) => {
              const r = results[check.id];
              return (
                <div key={check.id} className="p-4 flex items-start gap-3">
                  <div className="mt-0.5">
                    {r.status === 'PASSED' && <CheckCircle2 className="w-5 h-5 text-emerald-700" />}
                    {r.status === 'WARNING' && <AlertTriangle className="w-5 h-5 text-amber-700" />}
                    {r.status === 'FAILED' && <XCircle className="w-5 h-5 text-red-600" />}
                    {(r.status === 'RUNNING' || r.status === 'PENDING') && <Loader2 className="w-5 h-5 text-slate-500 animate-spin" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-800">{check.name}</span>
                      <span className="text-2xs font-semibold text-slate-500">{check.category}</span>
                    </div>
                    {r.message && <p className="text-xs text-slate-600 mt-1">{r.message}</p>}
                  </div>
                  <div className="text-left shrink-0">
                    <span className={`text-2xs font-bold px-2 py-0.5 rounded-full ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                    {r.durationMs !== undefined && <div className="text-2xs text-slate-500 mt-1 font-mono">{r.durationMs}ms</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <div role="group" aria-label="تصفية الفحوصات حسب الحالة" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {([
              { id: 'ALL' as const, label: 'إجمالي الفحوصات', count: CHECKS.length, dot: 'bg-blue-600', tone: 'text-slate-900', border: 'border-slate-200/90' },
              { id: 'PASSED' as const, label: STATUS_LABEL.PASSED, count: passedCount, dot: 'bg-emerald-600', tone: 'text-emerald-700', border: 'border-slate-200/90' },
              { id: 'WARNING' as const, label: STATUS_LABEL.WARNING, count: warningCount, dot: 'bg-amber-500', tone: warningCount > 0 ? 'text-amber-700' : 'text-slate-900', border: warningCount > 0 ? 'border-amber-200' : 'border-slate-200/90' },
              { id: 'FAILED' as const, label: STATUS_LABEL.FAILED, count: failedCount, dot: 'bg-red-600', tone: failedCount > 0 ? 'text-red-700' : 'text-slate-900', border: failedCount > 0 ? 'border-red-200' : 'border-slate-200/90' },
            ]).map((card) => {
              const active = statusFilter === card.id;
              return (
                <button
                  type="button"
                  key={card.id}
                  aria-pressed={active}
                  onClick={() => setStatusFilter((cur) => (cur === card.id ? 'ALL' : card.id))}
                  className={`min-h-11 rounded-2xl border bg-white p-4 text-right shadow-2xs transition-all ${
                    active ? 'ring-2 ring-blue-500/25 border-blue-500' : `${card.border} hover:border-slate-300`
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                    <span className={`h-2 w-2 rounded-full ${card.dot}`} aria-hidden="true" />
                    <span>{card.label}</span>
                  </div>
                  <div className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${card.tone}`}>{card.count}</div>
                </button>
              );
            })}
          </div>

          {visibleChecks.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 text-center text-xs text-slate-500">
              لا توجد فحوصات بهذه الحالة.{' '}
              <button type="button" onClick={() => setStatusFilter('ALL')} className="font-bold text-blue-700 hover:underline">عرض الكل</button>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
              {renderGroupCard('البنية التحتية والأمان', infraAll, infraVisible)}
              {renderGroupCard('المزامنة والبث والتكاملات', syncAll, syncVisible)}
            </div>
          )}
        </>
      )}
    </div>
  );
};
