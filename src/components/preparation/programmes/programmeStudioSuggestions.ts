import type { Episode, RundownSegment } from '../../../types';
import type { EpisodeResearch } from '../../../shared/episodeResearch';
import { minutesOf } from '../../../shared/durations';
import { plannedRundownTiming } from '../../../shared/rundown';

export type ProductionDraft = {
  key: string;
  title: string;
  detail: string;
  department: string;
  source: 'episode' | 'rundown' | 'research';
};

const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** Deterministic suggestions grounded only in the saved episode and its visible research. */
export function programmeStudioSuggestions(episode: Episode, research?: EpisodeResearch) {
  const topicTitles = (episode.topics || []).map(topic => clean(topic.title)).filter(Boolean);
  const segments = episode.rundown || episode.rundownSegments || [];
  const timing = plannedRundownTiming(segments, episode.durationMinutes);
  const usedSeconds = timing.knownSeconds;
  const slotSeconds = Math.max(0, Number(episode.durationMinutes || 0) * 60);
  const difference = slotSeconds - usedSeconds;
  const articles = research?.articles ?? [];

  const questions = topicTitles.slice(0, 6).map(topic => ({
    topic,
    question: `ما الدليل الأحدث الذي يغيّر فهم «${topic}»؟`,
    basis: articles.length ? `مراجعة ${articles.length} مادة مرتبطة بملف الحلقة` : 'محور محفوظ في سجل الحلقة',
  }));
  if (!questions.length && clean(episode.brief?.angle)) questions.push({
    topic: clean(episode.brief?.angle),
    question: `ما المعلومة أو الشهادة التي تختبر زاوية «${clean(episode.brief?.angle)}»؟`,
    basis: 'زاوية الحلقة المحفوظة',
  });

  const productionDrafts: ProductionDraft[] = [
    ...(episode.topics || []).filter(topic => topic.id && clean(topic.title)).map(topic => ({
      key: `${episode.id}:topic:${topic.id}`, title: `إعداد محور: ${clean(topic.title)}`.slice(0, 180),
      detail: clean(topic.title).slice(0, 1200), department: 'التحرير', source: 'episode' as const,
    })),
    { key: `${episode.id}:research`, title: `استكمال بحث: ${episode.title}`, detail: clean(episode.brief?.idea || episode.brief?.angle) || 'جمع أدلة ومصادر قابلة للتحقق قبل التسجيل.', department: 'التحرير', source: 'episode' },
    ...segments.filter(segment => segment.segmentType === 'REPORT').map(segment => ({
      key: `${episode.id}:report:${segment.id}`, title: `إعداد تقرير: ${clean(segment.title) || episode.title}`,
      detail: clean(segment.notes) || 'تحديد اللقطات والمقابلات والمواد المطلوبة ومراجعة الحقوق.', department: 'التقارير', source: 'rundown' as const,
    })),
    ...segments.filter(segment => segment.segmentType === 'INTRO' || segment.segmentType === 'OUTRO').map(segment => ({
      key: `${episode.id}:script:${segment.id}`, title: `مراجعة ${segment.segmentType === 'INTRO' ? 'مقدمة' : 'خاتمة'} الحلقة`,
      detail: clean(segment.title) || episode.title, department: 'الإعداد', source: 'rundown' as const,
    })),
  ];

  const promo = {
    title: clean(episode.title),
    description: clean(episode.brief?.angle || episode.description || episode.brief?.idea),
    clip: clean(episode.brief?.message || topicTitles[0] || episode.title),
    basis: articles.length ? `مبني على سجل الحلقة و${articles.length} مادة بحث ظاهرة` : 'مبني على سجل الحلقة فقط؛ يحتاج تدقيق المحرر',
  };
  const angle = clean(episode.brief?.angle);
  const message = clean(episode.brief?.message);
  const leadTopic = topicTitles[0];
  const script = {
    intro: angle ? `في هذه الحلقة، نبحث ${angle}، ونراجع ما توضحه المواد المرتبطة وما يحتاج إلى تحقق.` : '',
    transition: leadTopic ? `بعد استعراض «${leadTopic}»، ننتقل إلى شهادة الضيف ونراجع الأسئلة المفتوحة.` : '',
    outro: message ? `وقبل أن نختم، يبقى سؤال الحلقة: ${message}` : '',
    basis: angle || message || leadTopic ? 'صياغة أولية مبنية على زاوية الحلقة ومحاورها المحفوظة؛ راجعها قبل الاستخدام.' : 'أضف زاوية أو رسالة للحلقة لتكوين مسودة نصية مرتبطة بالسجل.',
  };

  const currentRows = segments.map((segment: RundownSegment, index) => ({
      id: segment.id,
      title: segment.title,
      type: segment.segmentType,
      topicId: segment.topicId,
      seconds: timing.rows[index]?.durationSeconds ?? null,
      currentIndex: index,
    }));
  const topicPosition = new Map((episode.topics || []).map((topic, index) => [topic.id, index]));
  const proposedRows = [...currentRows].sort((left, right) => {
    const broadRank = (type: string) => type === 'INTRO' ? -1 : type === 'OUTRO' ? 3 : type === 'BREAK' ? 2 : 0;
    const contentRank = (type: string) => type === 'LIVE_INTERVIEW' || type === 'DISCUSSION' ? 1 : 0;
    const leftRank = broadRank(left.type);
    const rightRank = broadRank(right.type);
    const leftTopic = topicPosition.get(left.topicId || '') ?? topicPosition.size;
    const rightTopic = topicPosition.get(right.topicId || '') ?? topicPosition.size;
    return leftRank - rightRank || leftTopic - rightTopic || contentRank(left.type) - contentRank(right.type) || left.currentIndex - right.currentIndex;
  });
  let proposedStart = 0;
  const proposedOrder = proposedRows.map((row, index) => {
    const originalIndex = currentRows.findIndex(item => item.id === row.id);
    const reason = row.type === 'INTRO' ? 'افتتاح الحلقة قبل التفاصيل.'
      : row.type === 'OUTRO' ? 'إبقاء الخاتمة في نهاية الرانداون.'
        : row.type === 'BREAK' ? 'تجميع الفواصل بعد محاور المحتوى.'
          : row.type === 'LIVE_INTERVIEW' || row.type === 'DISCUSSION'
            ? 'وضع النقاش بعد مواد السياق المرتبطة بمحوره.'
              : row.topicId && (row.type === 'REPORT' || row.type === 'NEWS_ITEM')
                ? 'تقديم التقرير أو الخبر بوصفه سياقًا قبل النقاش ضمن المحور.'
            : row.topicId ? 'ترتيب المحتوى بحسب تسلسل المحاور المحفوظ.'
              : 'الإبقاء على ترتيب هذه الفقرة لغياب محور مرتبط.';
    const startSeconds = proposedStart;
    if (row.seconds !== null) proposedStart += row.seconds;
    return { ...row, proposedIndex: index, startSeconds, moved: originalIndex !== index, reason };
  });
  return { questions, productionDrafts, promo, script, timing: {
    rows: currentRows,
    proposedOrder,
    usedSeconds,
    slotSeconds,
    remainingSeconds: difference,
    summary: minutesOf(usedSeconds, slotSeconds),
  } };
}

/** Stable key for a reviewed task draft, scoped to the episode revision. */
export function programmeTaskDraftKey(episodeId: string, revision: number, draftKey: string) {
  return `programme-task-draft:${episodeId}:${revision}:${draftKey}`;
}
