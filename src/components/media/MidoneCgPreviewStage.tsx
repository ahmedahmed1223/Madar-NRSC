import { useEffect, useState } from 'react';
import type { OgrafTemplateDocument } from '../../shared/ografTemplateDocument';

interface Preset {
  id: 'guest' | 'urgent' | 'report' | 'stat';
  label: string;
  hint: string;
  accent: string;
  tag: string;
  defaultTitle: string;
  defaultSubtitle: string;
}

const PRESETS: Preset[] = [
  {
    id: 'guest',
    label: 'شريط تعريف ضيف',
    hint: 'سطران · تبويب بترولي',
    accent: '#0093a7',
    tag: 'ضيف الحلقة',
    defaultTitle: 'اسم ضيف تجريبي',
    defaultSubtitle: 'الصفة · اسم الاستوديو',
  },
  {
    id: 'urgent',
    label: 'شريط عاجل',
    hint: 'شريط أحمر للبث الحي',
    accent: '#e7000b',
    tag: 'عاجل',
    defaultTitle: 'نص عاجل تجريبي',
    defaultSubtitle: 'مثال لعنوان فرعي',
  },
  {
    id: 'report',
    label: 'عنوان تقرير',
    hint: 'شارة ملف وموقع',
    accent: '#3b65a0',
    tag: 'تقرير خاص',
    defaultTitle: 'عنوان تقرير تجريبي',
    defaultSubtitle: 'اسم القسم · مدة التقرير',
  },
  {
    id: 'stat',
    label: 'بطاقة إحصائية',
    hint: 'أرقام جدولية جانبية',
    accent: '#537026',
    tag: 'بيانات',
    defaultTitle: 'قيمة إحصائية تجريبية',
    defaultSubtitle: 'اسم مصدر البيانات',
  },
];

function extractTemplateLines(template?: OgrafTemplateDocument): { title: string; subtitle: string } | null {
  if (!template) return null;
  const textLayers = template.layers.filter(
    (layer): layer is Extract<OgrafTemplateDocument['layers'][number], { kind: 'text' }> => layer.kind === 'text',
  );
  if (!textLayers.length) return null;
  return {
    title: textLayers[0].value,
    subtitle: textLayers[1]?.value ?? template.name,
  };
}

export function MidoneCgPreviewStage({ template }: { template?: OgrafTemplateDocument }) {
  const [expanded, setExpanded] = useState(false);
  return <div dir="rtl" className="min-w-0 space-y-2">
    <button type="button" aria-expanded={expanded} aria-controls="graphics-sample-preview"
      className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50"
      onClick={() => setExpanded(value => !value)}>
      {expanded ? 'إخفاء نماذج الشارات' : 'تجربة نماذج الشارات محليًا'}
    </button>
    <div id="graphics-sample-preview" hidden={!expanded}>
      <SamplePreview template={template} expanded={expanded} />
    </div>
  </div>;
}

function SamplePreview({ template, expanded }: { template?: OgrafTemplateDocument; expanded: boolean }) {
  const [presetId, setPresetId] = useState<Preset['id']>('guest');
  const [sample, setSample] = useState(false);
  const [headline, setHeadline] = useState(PRESETS[0].defaultTitle);
  const [subtitle, setSubtitle] = useState(PRESETS[0].defaultSubtitle);

  useEffect(() => {
    const lines = extractTemplateLines(template);
    setSample(!lines);
    if (!lines) {
      setPresetId('guest');
      setHeadline(PRESETS[0].defaultTitle);
      setSubtitle(PRESETS[0].defaultSubtitle);
      return;
    }
    setHeadline(lines.title);
    setSubtitle(lines.subtitle);
  }, [template]);

  if (!expanded) return null;
  const preset = PRESETS.find((item) => item.id === presetId) ?? PRESETS[0];

  const selectPreset = (next: Preset) => {
    setPresetId(next.id);
    setSample(true);
    setHeadline(next.defaultTitle);
    setSubtitle(next.defaultSubtitle);
  };

  return (
    <section
      aria-label="معاينة شاشة البث الآمنة 16:9"
      dir="rtl"
      className="theme-fixed grid min-w-0 grid-cols-1 gap-4 rounded-2xl border border-slate-800 bg-air-panel p-3 text-slate-100 shadow-md sm:p-4 lg:grid-cols-12"
    >
      <div className="min-w-0 space-y-3 lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-2 font-bold text-slate-100">
            <span className="size-2 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
            منصة المعاينة الآمنة (16:9)
          </span>
          <span className="rounded-md border border-slate-700 bg-air-card px-2 py-0.5 text-2xs text-slate-300">
            معاينة محلية فقط — لا تُرسل إلى الهواء
          </span>
        </div>
        <p className="text-xs text-slate-300">{template && !sample ? 'يعرض النموذج نصوص القالب فقط. راجع التصميم الفعلي في لوحة التحرير.' : 'مثال توضيحي — لا يمثل بيانات حقيقية'}</p>

        <div className="relative flex aspect-video w-full min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-slate-800 bg-slate-950 p-3 sm:p-5">
          <div
            className="pointer-events-none absolute inset-2.5 rounded border border-dashed border-slate-700/75 sm:inset-4"
            aria-hidden="true"
          />

          <div className="relative z-10 flex items-center justify-end">
            <div className="inline-flex items-center gap-2 rounded-[2px] border border-slate-700 bg-slate-900/90 px-2.5 py-1 text-2xs font-bold text-white">
              <span className="size-2 rounded-full" style={{ backgroundColor: preset.accent }} aria-hidden="true" />
              <span>مدار · {preset.tag}</span>
            </div>
          </div>

          <div className="pointer-events-none flex flex-1 items-center justify-center opacity-25" aria-hidden="true">
            <svg className="size-16 text-slate-400 sm:size-24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
            </svg>
          </div>

          <div
            className="relative z-10 max-w-[92%] self-start rounded-[2px] border-s-[6px] bg-slate-900/95 px-3.5 py-2 shadow-lg sm:max-w-[82%] sm:px-4 sm:py-2.5"
            style={{ borderInlineStartColor: preset.accent }}
          >
            <p className="truncate text-sm font-bold leading-snug text-white sm:text-base">{headline || 'السطر الرئيسي'}</p>
            <p className="mt-0.5 truncate text-xs font-medium text-slate-200">{subtitle || 'السطر الفرعي'}</p>
          </div>
        </div>
      </div>

      <aside className="flex min-w-0 flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 lg:col-span-4">
        <h2 className="text-sm font-bold text-white">نماذج الشارات للمعاينة</h2>
        <p className="text-xs text-slate-300">التعديلات هنا محلية، ولا تغيّر قالب الجرافيك المحفوظ.</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1" role="group" aria-label="اختيار قالب المعاينة">
          {PRESETS.map((item) => {
            const active = item.id === preset.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectPreset(item)}
                className={`flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-start transition-colors ${
                  active
                    ? 'border-sky-400 bg-air-card text-white'
                    : 'border-slate-800 bg-air-panel text-slate-200 hover:bg-air-card'
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs font-bold">{item.label}</span>
                  <span className="block truncate text-2xs text-slate-400">{item.hint}</span>
                </span>
                <span
                  className="h-5 w-8 shrink-0 rounded-[2px] border-s-4 bg-slate-900"
                  style={{ borderInlineStartColor: item.accent }}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-2 border-t border-slate-800 pt-2.5">
          <label className="grid min-w-0 gap-1 text-2xs font-semibold text-slate-300">
            السطر الرئيسي
            <input
              type="text"
              value={headline}
              onChange={(event) => setHeadline(event.target.value)}
              className="min-h-10 w-full min-w-0 rounded-lg border border-slate-700 bg-air-card px-2.5 text-xs text-white focus:border-sky-400 focus:outline-hidden"
            />
          </label>
          <label className="grid min-w-0 gap-1 text-2xs font-semibold text-slate-300">
            الصفة / السطر الفرعي
            <input
              type="text"
              value={subtitle}
              onChange={(event) => setSubtitle(event.target.value)}
              className="min-h-10 w-full min-w-0 rounded-lg border border-slate-700 bg-air-card px-2.5 text-xs text-white focus:border-sky-400 focus:outline-hidden"
            />
          </label>
        </div>
      </aside>
    </section>
  );
}
