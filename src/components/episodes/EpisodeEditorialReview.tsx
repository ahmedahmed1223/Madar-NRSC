import type { Episode } from '../../types';
import { normalizeSearchText } from '../../shared/arabicSearch';
import { countLabel } from '../../shared/arabicPlural';

const repetitions = { one: 'مرة واحدة', two: 'مرتان', few: 'مرات', many: 'مرة' };

function repeatedText(values: string[]) {
  const groups = new Map<string, { text: string; count: number }>();
  for (const text of values) {
    const key = normalizeSearchText(text);
    if (!key) continue;
    const existing = groups.get(key);
    if (existing) existing.count++;
    else groups.set(key, { text: text.trim(), count: 1 });
  }
  return [...groups.values()].filter(group => group.count > 1);
}

export function EpisodeEditorialReview({ episode, onOpen }: {
  episode: Pick<Episode, 'topics' | 'questions'>;
  onOpen: (tab: 'PLAN' | 'QUESTIONS') => void;
}) {
  const sections = [
    { tab: 'PLAN', title: 'محاور متطابقة', action: 'مراجعة المحاور',
      groups: repeatedText((episode.topics ?? []).map(topic => topic.title)) },
    { tab: 'QUESTIONS', title: 'أسئلة متطابقة', action: 'مراجعة الأسئلة',
      groups: repeatedText((episode.questions ?? []).map(question => question.questionText)) },
  ] as const;
  const withRepetitions = sections.filter(section => section.groups.length > 0);
  if (!withRepetitions.length) return null;
  const label = 'مراجعة تكرار المحاور والأسئلة';
  return (
    <li className="py-2">
      <details aria-label={label} className="rounded-lg border border-amber-200 bg-amber-50/70 px-3">
        <summary className="min-h-11 cursor-pointer content-center break-words font-semibold text-amber-900 focus-visible:outline-2 focus-visible:outline-blue-600">
          {label}
        </summary>
        <div className="space-y-2 pb-2">
          {withRepetitions.map(({ tab, title, action, groups }) => (
            <div key={tab} className="min-w-0">
              <h3 className="text-xs font-bold text-slate-800">{title}</h3>
              <ul className="mt-1 space-y-1 text-xs text-slate-700">
                {groups.map(({ text, count }) => (
                  <li key={text} className="flex min-w-0 flex-wrap gap-x-2">
                    <span className="min-w-0 break-words">{text}</span>
                    <span className="text-slate-600">{countLabel(count, repetitions)}</span>
                  </li>
                ))}
              </ul>
              <button type="button" onClick={() => onOpen(tab)}
                className="min-h-11 text-xs font-bold text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600">
                {action}
              </button>
            </div>
          ))}
        </div>
      </details>
    </li>
  );
}
