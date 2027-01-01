import type { WorkspaceAnswer } from '../../services/workspaceAssistant';

type GuideAnswer = Extract<WorkspaceAnswer, {kind: 'guide-results' | 'guide-query-required' | 'guide-no-results'}>;

export function isGuideAnswer(answer: WorkspaceAnswer): answer is GuideAnswer {
  return answer.kind === 'guide-results' || answer.kind === 'guide-query-required' || answer.kind === 'guide-no-results';
}

export function AssistantGuide({answer, onNavigate}: {answer: GuideAnswer; onNavigate: (path: string) => void}) {
  if (answer.kind === 'guide-query-required') return <p>اكتب موضوعًا بعد كلمة «دليل»، مثل «دليل التحقق بخطوتين».</p>;
  if (answer.kind === 'guide-no-results') return <p>لم أجد نتيجة في الدليل المتاح لحسابك. جرّب كلمات أبسط.</p>;
  return <ul dir="rtl" className="space-y-2 text-sm [overflow-wrap:anywhere]" aria-label="نتائج الدليل">
    {answer.matches.map(({id, path, title, text}) => {
      const verified = /^[a-z0-9-]+$/.test(id) && (path === '/help/' + id || path === '/guide/' + id);
      return <li key={path} className="border-s-2 border-current/20 ps-3">
        {verified ? <a className="inline-flex min-h-11 items-center font-semibold underline" href={path}
          onClick={event => {
            if (event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
            event.preventDefault();
            onNavigate(path);
          }}>{title}</a> : <strong>{title}</strong>}
        <p>{text}</p>
      </li>;
    })}
  </ul>;
}
