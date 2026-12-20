import type { NewsItem, StationEditorialDefaults } from '../types';
import { newsBodyDenial, plainText, UNTITLED_NEWS } from './newsWorkflow';
import { readSeconds } from './bulletins';

export const readinessProfiles = { balanced: 'متوازن', sources: 'أولوية توثيق المصدر', production: 'أولوية التجهيز للهواء' };
export type ReadinessProfile = keyof typeof readinessProfiles;
export const readinessKeys = ['newsReadiness', 'urgentReadiness', 'reportReadiness', 'studioReadiness'] as const;
export type ReadinessKey = typeof readinessKeys[number];
export type GraphicCheck = 'complete' | 'incomplete' | 'unknown';
const weights = {
  balanced: { title: 15, text: 30, source: 15, timing: 10, graphics: 10, links: 10, video: 10 },
  sources: { title: 15, text: 25, source: 30, timing: 5, graphics: 5, links: 15, video: 5 },
  production: { title: 10, text: 20, source: 10, timing: 15, graphics: 15, links: 5, video: 25 },
};
type Check = { key: keyof typeof weights.balanced; label: string; pass: boolean; block?: 'الإرسال' | 'الهواء' };
type Defaults = Pick<Required<StationEditorialDefaults>, ReadinessKey>;

function score(profile: ReadinessProfile, seconds: number, checks: Check[], graphic?: GraphicCheck) {
  if (graphic) checks.push({ key: 'graphics', label: graphic === 'unknown' ? 'تعذّر التحقّق من القالب' : 'حقول الجرافيك وتوقيته',
    pass: graphic === 'complete', block: graphic === 'incomplete' ? 'الإرسال' : undefined });
  // Renormalize only the visible criteria. Rounding cumulative endpoints makes their sum exactly 100.
  const factors = weights[profile];
  const total = checks.reduce((n, check) => n + factors[check.key], 0);
  let sum = 0, points = 0;
  const items = checks.map(check => {
    const previous = Math.round(sum * 100 / total);
    sum += factors[check.key];
    const weight = Math.round(sum * 100 / total) - previous;
    if (check.pass) points += weight;
    return { ...check, weight };
  });
  return { items, profile, seconds, points };
}

function linked(item: Partial<NewsItem>): Check[] {
  return [
    { key: 'source', label: 'توثيق المصدر', pass: !!item.sourceId && !!item.sourceName?.trim() },
    { key: 'links', label: 'وسوم أو تغطية مرتبطة', pass: !!item.storyId || !!item.keywords?.some(tag => tag.trim()) },
  ];
}

export function newsReadiness(item: Partial<NewsItem>, defaults: Defaults, graphic?: GraphicCheck) {
  const urgent = item.isBreaking || item.priority === 'URGENT' || item.priority === 'CRITICAL';
  const title = item.title?.trim() ?? '';
  const text = plainText(item.content);
  const seconds = readSeconds(text);
  // Evaluate independently so an incomplete headline doesn't mask an incomplete body.
  const bodyError = newsBodyDenial(item);
  return score(urgent ? defaults.urgentReadiness : defaults.newsReadiness, seconds, [
    { key: 'title', label: 'عنوان واضح · ٥ أحرف فأكثر', pass: title.length >= 5 && title !== UNTITLED_NEWS, block: 'الإرسال' },
    { key: 'text', label: 'نص مكتمل · ١٠ كلمات فأكثر', pass: !bodyError, block: 'الإرسال' },
    ...linked(item),
    { key: 'timing', label: 'نص قابل للقراءة', pass: seconds > 0 },
  ], graphic);
}

export function storyReadiness(input: {
  slug: string; script: string; reads: boolean; clip: boolean; videoReady: boolean;
  timing: { read: number; total: number }; news?: Partial<NewsItem>; linkedSource?: boolean; graphic?: GraphicCheck;
}, defaults: Defaults) {
  const checks: Check[] = [
    { key: 'title', label: 'عنوان القصة · حتى ٢٠٠ حرف', pass: !!input.slug.trim() && input.slug.trim().length <= 200, block: 'الإرسال' },
    { key: 'timing', label: 'مدة القصة', pass: input.timing.total > 0, block: 'الهواء' },
  ];
  if (input.reads) checks.push({ key: 'text', label: 'نص المذيع', pass: !!plainText(input.script), block: 'الهواء' });
  if (input.clip) checks.push({ key: 'video', label: 'فيديو ومدة محددة', pass: input.videoReady, block: 'الهواء' });
  if (input.news) checks.push(...linked(input.news));
  else if (input.linkedSource !== undefined) checks.push({ key: 'source', label: 'توثيق المصدر', pass: input.linkedSource });
  return score(input.clip ? defaults.reportReadiness : defaults.studioReadiness, input.timing.read, checks, input.graphic);
}
