import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { stationGroupsOf, stationScope, stationsOf } from '../../shared/stations';
import type { Story, User } from '../../types';
import { CoverageResearchPanel } from '../stories/CoverageResearchPanel';

interface Props {
  user: User;
  story?: Story;
  articleId?: string;
  sourceName?: string;
  dirty: boolean;
}

export function NewsEditorEvidence({ user, story, articleId, sourceName, dirty }: Props) {
  const settings = apiService.getSettings();
  const stations = stationScope(stationsOf(settings), user, stationGroupsOf(settings));
  const canRead = (stationId?: string) => !stationId || stations.has(stationId) || RbacService.hasPermission(user, 'system.settings');
  if (!RbacService.canOpenScreen(user, 'stories') || (story && !canRead(story.stationId))) {
    return <p className="text-sm text-slate-700">مراجعة أدلة التغطية غير متاحة ضمن صلاحياتك.</p>;
  }
  const articles = story ? apiService.getNews().filter(item => item.storyId === story.id && canRead(item.stationId)) : [];
  const ids = articles.map(item => item.id);
  if (articleId && ids.includes(articleId)) ids.unshift(...ids.splice(ids.indexOf(articleId), 1));
  return <section className="space-y-3 text-sm leading-6 text-slate-700" aria-label="أدلة الخبر">
    {sourceName && <p>مصدر الخبر · <strong>{sourceName}</strong></p>}
    {!story ? <p>اربط الخبر بتغطية من بيانات الخبر، ثم احفظ المسودة لمقارنة الاقتباسات بالمصادر المسجّلة.</p> : <>
      <h3 className="font-bold text-slate-900">{story.title}</h3>
      {(dirty || !articleId || !ids.includes(articleId)) && <p className="rounded-lg bg-amber-50 p-2 text-amber-800">
        تشمل المقارنة النسخ المحفوظة فقط. احفظ التعديلات لإدراجها في المراجعة.
      </p>}
      {ids.length > 0 ? <>
        <p>استرجع أدلة التغطية داخل مدار، ثم اختر «مقارنة ادعاء بالمصادر» لمراجعة الاقتباسات.</p>
        <CoverageResearchPanel storyId={story.id} userId={user.id} articleIds={ids} />
      </> : <p>لا توجد أخبار محفوظة متاحة للمقارنة في هذه التغطية.</p>}
    </>}
  </section>;
}
