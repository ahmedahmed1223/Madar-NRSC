import { UI_STYLE_OPTIONS, type UiStyle } from '../../shared/uiStyle';

export function UiStylePicker({ value, onChange, disabled }: { value: UiStyle; onChange: (style: UiStyle) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="mb-1 text-sm font-bold text-slate-700">نمط الواجهة</legend>
      <p className="text-xs leading-relaxed text-slate-600">
        يحدّد النمط الافتراضي لواجهة المؤسسة بعد الحفظ. يمكن لكل زميل اختيار النمط الذي يناسبه على جهازه فورًا من قائمة المظهر أو تفضيلات الجهاز.
      </p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {UI_STYLE_OPTIONS.map(([id, style]) => (
          <label
            key={id}
            className={`flex min-h-12 min-w-0 cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-slate-900 ${
              value === id ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <input
              type="radio"
              name="uiStyle"
              checked={value === id}
              onChange={() => onChange(id)}
              className="mt-1 size-4 shrink-0 accent-blue-700"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{style.label}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">{style.description}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
