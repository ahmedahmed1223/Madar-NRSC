import { useState } from 'react';
import { ArrowRight, CalendarClock, ClipboardCheck, Clapperboard, FilePenLine, GraduationCap, Images, Radio, UsersRound } from 'lucide-react';
import { ACADEMY_EXERCISES, type AcademyExercise } from '../../content/academy';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

const exerciseIcons = {
  handoff: CalendarClock, field: ClipboardCheck, news: FilePenLine, review: ClipboardCheck,
  episode: Clapperboard, media: Images, management: UsersRound, air: Radio,
} as const;

function Exercise({ exercise }: { exercise: AcademyExercise }) {
  const [choice, setChoice] = useState<number>();
  const [answer, setAnswer] = useState<number>();
  const Icon = exerciseIcons[exercise.id];
  return (
    <details className="group rounded-lg border border-slate-200 bg-white">
      <summary className="min-h-11 cursor-pointer rounded-lg px-4 py-3 font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600 group-open:border-b group-open:border-slate-200">
        <span className="ms-2 inline-flex max-w-[90%] items-center gap-2 align-middle">
          <Icon size={17} className="shrink-0 text-blue-700" aria-hidden="true" />
          <span>{exercise.title}</span>
        </span>
      </summary>
      <form className="space-y-3 px-4 py-4" onSubmit={event => { event.preventDefault(); setAnswer(choice); }}>
        <p className="max-w-prose text-sm leading-relaxed text-slate-700">{exercise.scenario}</p>
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="pb-2 text-sm font-semibold text-slate-900">ما الإجراء الأنسب؟</legend>
          {exercise.answers.map((option, index) => (
            <label key={option} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 has-checked:border-blue-600 has-checked:bg-blue-50">
              <input type="radio" name={'answer-' + exercise.id} className="shrink-0 accent-blue-600"
                checked={choice === index} onChange={() => { setChoice(index); setAnswer(undefined); }} />
              <span>{option}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={choice === undefined}
          className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
          مراجعة الإجابة
        </button>
        <div role="status">
          {answer !== undefined && (answer === exercise.correct ? (
            <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"><strong>إجابة صحيحة.</strong> {exercise.feedback}</p>
          ) : (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">جرّب خيارًا آخر بعد مراجعة المطلوب في الموقف.</p>
          ))}
        </div>
      </form>
    </details>
  );
}

export function AcademyView({ currentUser }: { currentUser: User }) {
  const exercises = ACADEMY_EXERCISES.filter(({ screen, permissions }) =>
    (!screen || RbacService.canOpenScreen(currentUser, screen)) &&
    (!permissions || permissions.some(permission => RbacService.hasPermission(currentUser, permission))));
  return (
    <div className="min-w-0 max-w-4xl space-y-4">
      <a href="/help" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigateTo.emit('/help');
      }} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-700 hover:underline">
        <ArrowRight className="size-4" aria-hidden="true" /> المساعدة
      </a>
      <header className="space-y-2">
        <h1 className="inline-flex items-center gap-2 text-xl font-bold text-slate-900">
          <GraduationCap className="size-5" aria-hidden="true" /> أكاديمية مدار
        </h1>
        <p className="max-w-prose text-sm leading-relaxed text-slate-700">
          اختر تمرينًا قصيرًا من التمارين المتاحة لحسابك. تستخدم الأكاديمية أمثلة مصطنعة، وتُراجع الإجابات داخل الصفحة.
        </p>
      </header>
      <section aria-label="تمارين تناسب عملك" className="space-y-2">
        {exercises.map(exercise => <Exercise key={exercise.id} exercise={exercise} />)}
      </section>
    </div>
  );
}
