import { ChevronLeft, Lock } from 'lucide-react';
import { NEWS_STATUS_LABELS } from '../../shared/newsWorkflow';
import { storyStatusName, type StoryStatus } from '../../shared/bulletins';
import type { NewsStatus } from '../../types';
import './EditorialStage.css';

type Stage = { kind: 'news'; status: NewsStatus } | { kind: 'story'; status: StoryStatus; returned?: boolean; killed?: boolean };

/** A status map, not a claim that skipped or optional steps have taken place. */
function steps(stage: Stage) {
  if (stage.kind === 'story') {
    if (stage.killed) return { labels: ['مستبعدة من النشرة'], current: 0 };
    return {
      labels: [stage.returned && stage.status === 'DRAFT' ? 'مُعادة للتعديل' : storyStatusName('DRAFT'), storyStatusName('READY'), storyStatusName('APPROVED')],
      current: stage.status === 'DRAFT' ? 0 : stage.status === 'READY' ? 1 : 2,
    };
  }
  const code = stage.status;
  const name = NEWS_STATUS_LABELS[code];
  if (code === 'ARCHIVED' || code === 'UNPUBLISHED' || code === 'REJECTED') return { labels: [name], current: 0 };
  const labels = [code === 'IN_PROGRESS' || code === 'NEEDS_REVISION' ? name : NEWS_STATUS_LABELS.DRAFT,
    NEWS_STATUS_LABELS.UNDER_REVIEW, NEWS_STATUS_LABELS.APPROVED,
    ...(code === 'SCHEDULED' ? [name] : []), NEWS_STATUS_LABELS.PUBLISHED];
  return { labels, current: labels.indexOf(name) };
}

export function EditorialStage(props: Stage & { holder?: string; pending?: boolean }) {
  const { labels, current } = steps(props);
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 max-sm:flex-1 max-sm:gap-1">
    <ol aria-label="مراحل التحرير" className="flex min-w-0 flex-wrap items-center gap-1">
      {labels.map((label, index) => <li key={label} aria-current={current === index ? 'step' : undefined}
          className={current === index ? 'rounded-md bg-blue-50 px-2 py-1 font-bold text-blue-800' : 'hidden items-center gap-1 sm:flex'}>
        {index > 0 && current !== index && <ChevronLeft size={12} aria-hidden="true" />}
        {current === index && props.pending ? 'محليًا · ' : ''}{label}
      </li>)}
    </ol>
    {props.holder && <span title={'التحرير لدى ' + props.holder} className="inline-flex min-w-0 items-center gap-1 font-semibold max-sm:flex-1">
      <Lock size={13} className="shrink-0" aria-hidden="true" /><span className="max-sm:sr-only">التحرير لدى</span> <bdi className="wrap-anywhere max-sm:truncate">{props.holder}</bdi>
    </span>}
  </div>;
}
