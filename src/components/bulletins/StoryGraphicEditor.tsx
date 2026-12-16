import { X } from 'lucide-react';
import { switchGraphicTemplate, type GraphicKindDefinition, type StoryGraphic } from '../../shared/bulletins';
import { SearchableSelect } from '../common/SearchableSelect';

interface Props {
  graphic: StoryGraphic;
  index: number;
  kinds: GraphicKindDefinition[];
  canEdit: boolean;
  onChange: (next: StoryGraphic) => void;
  onRemove: () => void;
}

export function StoryGraphicEditor({ graphic: g, index: i, kinds, canEdit, onChange, onRemove }: Props) {
  const selected = kinds.find(k => k.id === (g.graphicKindId || g.kind));
  // Keep the saved field order until the editor explicitly adopts the current template.
  const fields = g.fields || [];
  const current = selected?.fields || [];
  const changedFields = fields.length !== current.length || fields.some((label, index) => label !== current[index]);
  return (
    <div role="group" aria-label={`الشارة ${i + 1}`} data-graphic-index={i}
      className="flex min-w-0 flex-wrap items-start gap-3 border-b border-slate-200 pb-3">
      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold text-slate-800 [overflow-wrap:anywhere]">{i + 1}. {selected?.name || g.kind}</span>
        {canEdit && (
          <button type="button" onClick={onRemove}
            aria-label={`حذف الشارة ${i + 1}`} title="حذف الشارة"
            className="inline-flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:ring-2 lg:pointer-fine:size-9">
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>
      <div className="w-full min-w-0 sm:w-48">
        <SearchableSelect
          label={`نوع الشارة ${i + 1}`} aria-label={`نوع الشارة ${i + 1}`}
          disabled={!canEdit}
          value={g.graphicKindId || g.kind}
          options={kinds.filter(k => !k.archived || k.id === g.graphicKindId).map(k => ({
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
      {fields?.length ? (
        <div className="grid min-w-0 flex-1 basis-56 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
          {fields.map((field, index) => (
            <label key={index} className="min-w-0 text-xs font-semibold text-slate-700 [overflow-wrap:anywhere]">
              {field}
              <textarea data-graphic-text dir="auto" readOnly={!canEdit} rows={2}
                value={g.lines[index] || ''}
                onChange={event => onChange({ ...g, lines: fields.map((_, j) => j === index ? event.target.value : g.lines[j] || '') })}
                className="mt-1 block min-h-11 w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-normal text-slate-800" />
            </label>
          ))}
        </div>
      ) : <textarea
        data-graphic-text dir="auto"
        aria-label={`نص الشارة ${i + 1}`}
        rows={2}
        readOnly={!canEdit}
        value={g.lines.join('\n')}
        onChange={(e) => onChange({ ...g, lines: e.target.value.split('\n') })}
        placeholder="سطر لكل سطر في الشارة"
        className="flex-1 min-h-24 min-w-0 basis-40 px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm"
      />}
    </div>
  );
}
