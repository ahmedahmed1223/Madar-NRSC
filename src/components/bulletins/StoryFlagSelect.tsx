import { apiService } from '../../services/api';
import { storyFlagsOf } from '../../shared/storyFlags';

export function StoryFlagSelect({ value, onChange, disabled, label }: {
  value?: string; onChange: (value: string | undefined) => void; disabled: boolean; label: string;
}) {
  const flags = storyFlagsOf(apiService.getSettings());
  const replacement = flags.find(flag => flag.id === value && flag.archived)?.replacementId;
  return <select aria-label={label} value={value ?? ''} disabled={disabled}
    onChange={event => onChange(event.target.value || undefined)}
    className="min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-800 disabled:opacity-60">
    <option value="">دون حالة تحريرية</option>
    {flags.filter(item => !item.archived || item.id === value).map(item =>
      <option key={item.id} value={item.id} disabled={item.archived}>{item.name}{item.archived ? ' · مؤرشفة' : item.id === replacement ? ' · البديل المقترح' : ''}</option>
    )}
  </select>;
}
