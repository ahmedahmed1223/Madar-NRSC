import { createContext, useContext } from 'react';
import { MessagesSquare, Sparkles } from 'lucide-react';

export type AssistantMode = 'free' | 'proactive' | 'editorial';
export const AssistantEntryContext = createContext<((mode: AssistantMode) => void) | null>(null);

export function AssistantEntry() {
  const open = useContext(AssistantEntryContext);
  if (!open) return null;
  return <div role="group" aria-label="محادثة مع مساعد مدار"
    className="inline-flex max-w-full items-stretch divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800">
    <button type="button" onClick={() => open('free')}
      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 hover:bg-slate-100 focus-visible:ring-2">
      <MessagesSquare size={16} aria-hidden />الوضع الحر
    </button>
    <button type="button" onClick={() => open('proactive')}
      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-blue-800 hover:bg-blue-50 focus-visible:ring-2">
      <Sparkles size={16} aria-hidden />الوضع الاستباقي
    </button>
  </div>;
}
