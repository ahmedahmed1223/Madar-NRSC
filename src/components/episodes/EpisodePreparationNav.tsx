import { FileText, HelpCircle, Layers, ListOrdered, MessageSquareText, Users } from 'lucide-react';
import type { Episode } from '../../types';
import { countLabel } from '../../shared/arabicPlural';
import { EP_NOUNS } from '../../shared/episodeNouns';

export type EpisodePreparationTab = 'PLAN' | 'RUNDOWN' | 'QUESTIONS' | 'GUESTS' | 'SCRIPT' | 'NOTES';

export function EpisodePreparationNav({ active, episode, guests, notes, onChange }: {
  active: EpisodePreparationTab;
  episode: Episode;
  guests: number;
  notes: number;
  onChange: (tab: EpisodePreparationTab) => void;
}) {
  const links = [
    { id: 'PLAN', label: 'تحضير الحلقة (' + countLabel(episode.topics?.length || 0, EP_NOUNS.topic) + ')', icon: Layers },
    { id: 'RUNDOWN', label: 'الرانداون (' + (episode.rundown?.length || 0) + ')', icon: ListOrdered },
    { id: 'QUESTIONS', label: 'أسئلة الحوارات (' + (episode.questions?.length || 0) + ')', icon: HelpCircle },
    { id: 'GUESTS', label: 'الضيوف والحجز (' + guests + ')', icon: Users },
    { id: 'SCRIPT', label: 'سكريبت المقدمة والأوتوكيو', icon: FileText },
    { id: 'NOTES', label: 'ملاحظات الفريق (' + notes + ')', icon: MessageSquareText },
  ] as const;
  return (
    <nav aria-label="خطوات إعداد الحلقة"
      className="grid min-w-0 grid-cols-2 items-stretch gap-1.5 scroll-mt-4 rounded-xl border border-slate-200 bg-white p-1.5 text-xs font-bold sm:flex sm:flex-wrap sm:gap-2">
      {links.map(({ id, label, icon: Icon }) => <button
        key={id} type="button" id={`episode-tab-${id}`} aria-pressed={active === id} onClick={() => onChange(id)}
        className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-start text-slate-700 transition-colors aria-[pressed=false]:hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-900">
        <Icon className="size-4 shrink-0" aria-hidden />
        <span>{label}</span>
      </button>)}
    </nav>
  );
}
