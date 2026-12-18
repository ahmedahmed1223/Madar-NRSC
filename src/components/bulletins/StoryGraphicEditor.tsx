import { useId, type ChangeEvent } from 'react';
import { ArrowDown, ArrowUp, Copy, X } from 'lucide-react';
import { graphicFieldValueError, switchGraphicTemplate, type GraphicKindDefinition, type StoryGraphic } from '../../shared/bulletins';
import { SearchableSelect } from '../common/SearchableSelect';

interface Props {
  graphic: StoryGraphic;
  index: number;
  kinds: GraphicKindDefinition[];
  canEdit: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  canDuplicate?: boolean;
  onChange: (next: StoryGraphic) => void;
  onRemove: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDuplicate?: () => void;
}

export function StoryGraphicEditor({
  graphic: g,
  index: i,
  kinds,
  canEdit,
  canMoveUp,
  canMoveDown,
  canDuplicate,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  onDuplicate,
}: Props) {
  const id = useId();
  const selected = kinds.find(k => k.id === (g.graphicKindId || g.kind));
  // Keep the saved field order until the editor explicitly adopts the current template.
  const fields = g.fields || [];
  const current = selected?.fields || [];
  const changedFields = fields.length !== current.length || fields.some((label, index) =>
    label !== current[index] || (g.fieldTypes?.[index] ?? 'text') !== (selected?.fieldTypes?.[index] ?? 'text'));
  const nonEmptyLines = g.lines.map(line => line.trim()).filter(Boolean);

  return (
    <div role="group" aria-label={`الشارة ${i + 1}`} data-graphic-index={i}
      className="flex min-w-0 flex-wrap items-start gap-3 border-b border-slate-200 pb-3">
      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold text-slate-800 [overflow-wrap:anywhere]">{i + 1}. {selected?.name || g.kind}</span>
        {canEdit && (
          <div className="flex items-center gap-1">
            {onMoveUp && (
              <button type="button" onClick={onMoveUp} disabled={!canMoveUp}
                aria-label={`نقل الشارة ${i + 1} للأعلى`} title="تحريك للأعلى"
                className="inline-flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 focus-visible:ring-2 lg:pointer-fine:size-9">
                <ArrowUp className="size-4" aria-hidden />
              </button>
            )}
            {onMoveDown && (
              <button type="button" onClick={onMoveDown} disabled={!canMoveDown}
                aria-label={`نقل الشارة ${i + 1} للأسفل`} title="تحريك للأسفل"
                className="inline-flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 focus-visible:ring-2 lg:pointer-fine:size-9">
                <ArrowDown className="size-4" aria-hidden />
              </button>
            )}
            {onDuplicate && (
              <button type="button" onClick={onDuplicate} disabled={canDuplicate === false}
                aria-label={`تكرار الشارة ${i + 1}`} title="تكرار الشارة"
                className="inline-flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 focus-visible:ring-2 lg:pointer-fine:size-9">
                <Copy className="size-4" aria-hidden />
              </button>
            )}
            <button type="button" onClick={onRemove}
              aria-label={`حذف الشارة ${i + 1}`} title="حذف الشارة"
              className="inline-flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:ring-2 lg:pointer-fine:size-9">
              <X className="size-4" aria-hidden />
            </button>
          </div>
        )}
      </div>
      <div className="w-full min-w-0 sm:max-w-xs">
        <SearchableSelect
          label={`نوع الشارة ${i + 1}`} aria-label={`نوع الشارة ${i + 1}`}
          disabled={!canEdit}
          value={g.graphicKindId || g.kind}
          options={kinds.filter(k => !k.archived || k.id === (g.graphicKindId || g.kind)).map(k => ({
            value: k.id, label: k.archived ? k.name + ' (مؤرشفة)' : k.name, keywords: [k.base, ...(k.fields || [])].join(' '), disabled: k.archived,
          }))}
          onChange={id => {
            const choice = kinds.find(k => k.id === id && !k.archived);
            if (choice) onChange(switchGraphicTemplate(choice, g));
          }}
          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white"
        />
        {canEdit && selected && !selected.archived && changedFields && (
          <button type="button" className="min-h-11 text-xs font-bold text-blue-700 hover:underline"
            onClick={() => onChange(switchGraphicTemplate(selected, g))}>استخدام حقول القالب الحالية</button>
        )}
      </div>
      {fields.length ? (
        <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
          {fields.map((field, index) => {
            const type = g.fieldTypes?.[index] ?? 'text';
            const value = g.lines[index] || '';
            const trimmedLength = [...value.trim()].length;
            const longLineLimit = index === 0 ? 45 : 65;
            const error = graphicFieldValueError(type, value);
            const errorId = `${id}-error-${index}`;
            const control = {
              value, readOnly: !canEdit, 'data-graphic-text': true, 'aria-invalid': !!error,
              'aria-describedby': error ? errorId : undefined,
              onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                onChange({ ...g, lines: fields.map((_, j) => j === index ? event.target.value : g.lines[j] || '') }),
              className: 'mt-1 block min-h-11 w-full min-w-0 resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-base leading-7 font-normal text-slate-800 aria-invalid:border-amber-700',
            };
            // Native pickers discard incompatible text transferred from an older template.
            const incompatible = (type === 'date' || type === 'time') && !!error;
            return (
              <div key={index} className={type === 'long' ? 'col-span-full min-w-0' : 'min-w-0'}>
                <label className="block text-xs font-semibold text-slate-700 [overflow-wrap:anywhere]">
                  {field}
                  {type === 'text' || type === 'long' || /[\r\n]/.test(value) ? (
                    <textarea {...control} dir="auto" rows={type === 'long' ? 5 : 3} />
                  ) : (
                    <input {...control} value={type === 'date' || type === 'time' ? value.trim() : value}
                      dir="ltr" type={type === 'number' || incompatible ? 'text' : type}
                      inputMode={type === 'number' ? 'decimal' : undefined}
                      placeholder={type === 'number' ? '١٢٫٥' : type === 'url' ? 'https://…' : undefined} />
                  )}
                </label>
                {(type === 'text' || type === 'long') && trimmedLength > 0 && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs" aria-live="off">
                    <span className="text-slate-600"><bdi dir="ltr">{trimmedLength}</bdi> حرفًا</span>
                    {type === 'text' && trimmedLength > longLineLimit && (
                      <span className="font-semibold text-amber-800">سطر طويل على الشاشة — يُفضّل اختصاره لتجنّب القص</span>
                    )}
                  </div>
                )}
                {error && <p id={errorId} className="mt-1 text-xs font-semibold text-amber-800">{error}</p>}
              </div>
            );
          })}
        </div>
      ) : <textarea
        data-graphic-text dir="auto"
        aria-label={`نص الشارة ${i + 1}`}
        rows={3}
        readOnly={!canEdit}
        value={g.lines.join('\n')}
        onChange={(e) => onChange({ ...g, lines: e.target.value.split('\n') })}
        placeholder="سطر لكل سطر في الشارة"
        className="w-full min-h-28 min-w-0 resize-y px-3 py-2 border border-slate-300 rounded-lg text-base leading-7"
      />}
      {nonEmptyLines.length > 0 && (
        <div
          className="theme-fixed w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          aria-label={`معاينة الشارة ${i + 1}`}
        >
          <span className="mb-1 inline-block rounded bg-slate-800 px-1.5 py-0.5 text-2xs font-semibold text-sky-300">
            {selected?.name || g.kind}
          </span>
          <p className="text-sm font-bold leading-snug text-white break-words">{nonEmptyLines[0]}</p>
          {nonEmptyLines.slice(1).map((line, lineIdx) => (
            <p key={lineIdx} className="mt-0.5 text-xs leading-relaxed text-slate-200 break-words">{line}</p>
          ))}
        </div>
      )}
    </div>
  );
}
