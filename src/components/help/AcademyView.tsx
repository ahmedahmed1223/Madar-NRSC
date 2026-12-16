import { useState } from 'react';
import { HandoffPractice } from './HandoffPractice';
import { PairedHandoff } from './PairedHandoff';
import { ArrowRight, CalendarClock, ClipboardCheck, Clapperboard, FilePenLine, GraduationCap, Images, Radio, UsersRound } from 'lucide-react';
import { ACADEMY_EXERCISES, ACADEMY_TRAINING_PATHS, type AcademyExercise } from '../../content/academy';
import { AcademyTrainingPath } from './AcademyTrainingPath';
import { filterAcademyTrainingPaths } from '../../shared/academyTraining';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { useUiStyle } from '../../hooks/useUiStyle';
import type { User } from '../../types';

const exerciseIcons = {
  handoff: CalendarClock, field: ClipboardCheck, news: FilePenLine, review: ClipboardCheck,
  episode: Clapperboard, media: Images, management: UsersRound, air: Radio,
} as const;

function Exercise({ exercise }: { exercise: AcademyExercise }) {
  const { isClassic } = useUiStyle();
  const [choice, setChoice] = useState<number>();
  const [answer, setAnswer] = useState<number>();
  const Icon = exerciseIcons[exercise.id];
  return (
    <details className={isClassic
      ? 'group min-w-0 rounded-lg border border-slate-200 bg-white'
      : 'group min-w-0 rounded-2xl border border-slate-200/90 bg-white shadow-2xs'}>
      <summary className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 ${isClassic ? 'rounded-lg' : 'rounded-2xl'} px-4 py-3 font-semibold text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 group-open:rounded-b-none group-open:border-b group-open:border-slate-200 group-open:bg-blue-50 [&::-webkit-details-marker]:hidden`}>
        <span className="inline-flex min-w-0 items-center gap-2">
          <Icon size={17} className="shrink-0 text-blue-700" aria-hidden="true" />
          <span className="min-w-0">{exercise.title}</span>
        </span>
      </summary>
      <form className="space-y-3 px-4 py-4" onSubmit={event => { event.preventDefault(); setAnswer(choice); }}>
        <p className="max-w-prose text-sm leading-relaxed text-slate-700">{exercise.scenario}</p>
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="pb-2 text-sm font-semibold text-slate-900">ما الإجراء الأنسب؟</legend>
          {exercise.answers.map((option, index) => (
            <label key={option} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 transition-colors hover:bg-slate-50 has-checked:border-blue-600 has-checked:bg-blue-50 has-checked:ring-1 has-checked:ring-blue-600">
              <input type="radio" name={'answer-' + exercise.id} className="size-4 shrink-0 accent-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                checked={choice === index} onChange={() => { setChoice(index); setAnswer(undefined); }} />
              <span>{option}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={choice === undefined}
          className="min-h-11 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50">
          مراجعة الإجابة
        </button>
        <div role="status">
          {answer !== undefined && (answer === exercise.correct ? (
            <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"><strong>إجابة صحيحة.</strong> {exercise.feedback}</p>
          ) : (
            <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">جرّب خيارًا آخر بعد مراجعة المطلوب في الموقف.</p>
          ))}
        </div>
      </form>
    </details>
  );
}

export function AcademyView({ currentUser }: { currentUser: User }) {
  const { isClassic } = useUiStyle();
  const exercises = ACADEMY_EXERCISES.filter(({ screen, permissions }) =>
    (!screen || RbacService.canOpenScreen(currentUser, screen)) &&
    (!permissions || permissions.some(permission => RbacService.hasPermission(currentUser, permission))));
  const paths = filterAcademyTrainingPaths(
    ACADEMY_TRAINING_PATHS,
    screen => RbacService.canOpenScreen(currentUser, screen),
    permission => RbacService.hasPermission(currentUser, permission),
  );
  return (
    <div className="min-w-0 max-w-4xl space-y-4">
      <a href="/help" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigateTo.emit('/help');
      }} className={isClassic
        ? 'inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-700 underline-offset-4 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'
        : 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'}>
        <ArrowRight className="size-4" aria-hidden="true" /> المساعدة
      </a>
      {isClassic ? (
        <header className="space-y-2">
          <h1 className="inline-flex items-center gap-2 text-xl font-bold text-slate-900">
            <GraduationCap className="size-5" aria-hidden="true" /> أكاديمية مدار
          </h1>
          <p className="max-w-prose text-sm leading-relaxed text-slate-700">
            اتبع مسارًا يناسب صلاحياتك أو جرّب تمرينًا قصيرًا. تستخدم الأكاديمية مواقف مصطنعة، وتبقى الإجابات والنتائج داخل الصفحة.
          </p>
        </header>
      ) : (
        <header className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs">
          <div className="flex items-start gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
              <GraduationCap className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <h1 className="no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">أكاديمية مدار</h1>
              <p className="max-w-prose text-sm leading-relaxed text-slate-700">
                اتبع مسارًا يناسب صلاحياتك أو جرّب تمرينًا قصيرًا. تستخدم الأكاديمية مواقف مصطنعة، وتبقى الإجابات والنتائج داخل الصفحة.
              </p>
            </div>
          </div>
        </header>
      )}
      {paths.length > 0 && <section aria-label="مسارات التدريب حسب الصلاحية" className="space-y-3">
        <div className="border-b border-slate-200 pb-2">
          <h2 className="m-0 text-lg font-bold text-slate-900">تدريب حسب دورك</h2>
          <p className="mb-0 mt-1 max-w-prose text-sm leading-relaxed text-slate-700">
            مسارات مبنية على شاشات مدار وصلاحيات حسابك الحالية. افتح الشاشة عند الحاجة، أو جرّب الموقف الاصطناعي داخل الصفحة.
          </p>
        </div>
        {paths.map(path => <AcademyTrainingPath key={path.id} path={path} />)}
        <p className="m-0 text-xs leading-relaxed text-slate-600">
          تبقى النتائج في هذه الصفحة فقط؛ لا تغيّر سجلات العمل أو الصلاحيات ولا ترسل أوامر بث.
        </p>
      </section>}
      <HandoffPractice />
      <PairedHandoff key={currentUser.id} />
      <section aria-label="تمارين قصيرة" className="space-y-2.5">
        <h2 className="text-base font-semibold text-slate-900">تمارين تناسب عملك</h2>
        {exercises.map(exercise => <Exercise key={`short-${exercise.id}`} exercise={exercise} />)}
      </section>
    </div>
  );
}
