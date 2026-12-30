import { useState } from 'react';
import { ArrowDown, ArrowUp, Save, Trash2 } from 'lucide-react';
import { apiFetch } from '../../services/http';
import {
  managementPath,
  sectionNames,
  type ManagementMetric,
  type ManagementPreset,
  type ManagementSource,
  type ReportLayout,
  type ReportOptions,
} from '../../shared/managementReports';
export const field =
  'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 min-h-11 lg:min-h-9';
export const button =
  'inline-flex min-h-11 lg:min-h-9 items-center justify-center gap-1.5 px-3 py-1 text-xs font-semibold transition-colors rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 disabled:opacity-50';
export const primary =
  'inline-flex min-h-11 lg:min-h-9 gap-1.5 rounded-lg bg-teal-800 px-4 py-1.5 text-sm font-semibold text-white items-center justify-center hover:bg-teal-900 disabled:opacity-50';

function OrderedChoices<T extends string>({
  names,
  values,
  change,
}: {
  names: Record<T, string>;
  values: T[];
  change: (v: T[]) => void;
}) {
  const list = [...values, ...(Object.keys(names) as T[]).filter((k) => !values.includes(k))];
  const move = (index: number, direction: number) => {
    const updated = values.slice();
    updated.splice(index + direction, 0, ...updated.splice(index, 1));
    change(updated);
  };
  return (
    <div className="grid max-h-72 gap-1 overflow-auto">
      {list.map((key, i) => {
        const active = values.includes(key);
        return (
          <div key={key} className="flex min-h-10 items-center gap-1 border-b border-slate-100">
            <label className="flex flex-1 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={active}
                disabled={active && values.length === 1}
                onChange={() => change(active ? values.filter((k) => k !== key) : [...values, key])}
              />
              {names[key]}
            </label>
            {active &&
              [-1, 1].map((dir) => (
                <button
                  type="button"
                  className="inline-grid size-10 place-items-center rounded hover:bg-slate-100 disabled:opacity-30"
                  key={dir}
                  aria-label={(dir < 0 ? 'تقديم ' : 'تأخير ') + names[key]}
                  disabled={i + dir < 0 || i + dir >= values.length}
                  onClick={() => move(i, dir)}
                >
                  {dir < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
                </button>
              ))}
          </div>
        );
      })}
    </div>
  );
}

export function ManagementLayouts({
  source,
  layout,
  set,
  options,
  metrics,
  update,
  reset,
}: {
  source: ManagementSource;
  layout: ReportLayout;
  set: (next: ReportLayout) => void;
  options: ReportOptions;
  metrics: ManagementMetric[];
  update: (items: ManagementPreset[]) => void;
  reset: () => void;
}) {
  const [selected, pick] = useState(''),
    [shared, share] = useState(false),
    [message, tell] = useState(''),
    [busy, wait] = useState(false);
  const existing = options.templates.find((t) => t.id === selected);
  const names = Object.fromEntries(metrics.map((m) => [m.id, m.label]));
  const chosen = layout.metrics.length ? layout.metrics.filter((id) => Object.hasOwn(names, id)) : Object.keys(names);
  const save = async (remove = false, asNew = false) => {
    const old = asNew ? undefined : existing;
    if (remove && !window.confirm('حذف قالب «' + old?.title + '»؟')) return;
    wait(true);
    tell('');
    try {
      const { data } = await apiFetch<{ data: ManagementPreset[] }>(managementPath + '/templates', {
        method: 'POST',
        json: { ...layout, source, shared: old?.shared ?? shared, id: old?.id, version: old?.version ?? 0, remove },
      });
      update([...options.templates.filter((t) => t.shared !== (old?.shared ?? shared)), ...data]);
      pick(remove ? '' : (data[0]?.id ?? ''));
      tell(remove ? 'حُذف القالب.' : 'حُفظ القالب دون بيانات الموظفين.');
    } catch (e) {
      tell((e as Error).message);
    } finally {
      wait(false);
    }
  };
  return (
    <details className="no-print rounded-xl border border-slate-200 bg-white px-3">
      <summary className="cursor-pointer py-3 text-sm font-bold">
        تخصيص التقرير والقوالب {existing ? ' · ' + existing.title : ''}
      </summary>
      <div className="mb-3 grid gap-4 lg:grid-cols-3">
        <div className="grid content-start gap-3">
          <label>
            قالب التقرير
            <select
              className={field}
              value={selected}
              onChange={(e) => {
                const next = options.templates.find((t) => t.id === e.target.value);
                pick(e.target.value);
                tell('');
                share(false);
                if (!next) {
                  reset();
                  return;
                }
                const { title, sections, metrics, chart, group, compare } = next;
                set({ title, sections, metrics, chart, group, compare });
              }}
            >
              <option value="">التخطيط الافتراضي</option>
              {options.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {t.shared ? 'إداري' : 'شخصي'}
                </option>
              ))}
            </select>
          </label>
          <label>
            عنوان التقرير
            <input
              className={field}
              maxLength={90}
              value={layout.title}
              onChange={(e) => set({ ...layout, title: e.target.value })}
            />
          </label>
          <label>
            الرسم
            <select
              className={field}
              value={layout.chart}
              onChange={(e) => set({ ...layout, chart: e.target.value === 'line' ? 'line' : 'bar' })}
            >
              <option value="line">خطي</option>
              <option value="bar">أعمدة</option>
            </select>
          </label>
          {options.canShare && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={shared} onChange={(e) => share(e.target.checked)} />
              مشاركة القالب الجديد مع المخوّلين
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {(!existing?.shared || options.canShare) && (
              <button type="button" className={button} disabled={busy || !layout.title.trim()} onClick={() => save()}>
                <Save size={15} />
                {existing ? 'تحديث القالب' : 'حفظ القالب'}
              </button>
            )}
            {existing && (
              <button type="button" className={button} disabled={busy} onClick={() => save(false, true)}>
                حفظ نسخة
              </button>
            )}
            {existing && (!existing.shared || options.canShare) && (
              <button type="button" aria-label="حذف القالب" className={button} disabled={busy} onClick={() => save(true)}>
                <Trash2 size={16} />
              </button>
            )}
          </div>
          {message && <div role="status">{message}</div>}
        </div>
        <fieldset className="min-w-0">
          <legend className="font-semibold">الأقسام وترتيبها</legend>
          <OrderedChoices
            names={sectionNames}
            values={layout.sections}
            change={(sections) => set({ ...layout, sections })}
          />
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="font-semibold">المؤشرات وترتيبها</legend>
          <OrderedChoices names={names} values={chosen} change={(metrics) => set({ ...layout, metrics })} />
        </fieldset>
      </div>
    </details>
  );
}
