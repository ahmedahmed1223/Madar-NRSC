import React from 'react';
import { AssistantEntry, AssistantEntryContext } from '../aiWorkspace/AssistantEntry';
import { useUiStyle } from '../../hooks/useUiStyle';
import {
  ArrowLeftRight,
  Bot,
  CheckCircle,
  Clock,
  Copy,
  MessagesSquare,
  Settings2,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type { NewsItem, NewsPriority } from '../../types';
import { countLabel } from '../../shared/arabicPlural';
import { NewsTemplatePicker } from './NewsTemplatePicker';
import { ExportMenu, docContext } from '../common/ExportMenu';
import { newsStoryDoc } from '../../services/documents/builders';
import type { RequestDraft } from '../requests/RequestFormPage';

export type AiToolMode = 'TV_REWRITE' | 'PROMPTER_POLISH' | 'PROOFREAD' | 'HEADLINES' | 'ANCHOR_LEAD';

const AI_TOOLS: { label: string; hint: string; mode: AiToolMode; full?: boolean }[] = [
  { label: 'تدقيق لغوي', hint: 'تصويب الأخطاء دون تغيير المعنى', mode: 'PROOFREAD' },
  { label: 'تشكيل كامل', hint: 'حركات لكل الكلمات للقراءة على الهواء', mode: 'PROMPTER_POLISH', full: true },
  { label: 'تشكيل للتلقين', hint: 'تشكيل انتقائي وتقسيم الجمل الطويلة', mode: 'PROMPTER_POLISH' },
  { label: 'صياغة تلفزيونية', hint: 'مقدمة المذيع ونص التقرير', mode: 'TV_REWRITE' },
  { label: 'عناوين بديلة', hint: 'ثلاثة عناوين بأساليب مختلفة', mode: 'HEADLINES' },
  { label: 'مقدمة المذيع', hint: 'مقدمتان قبل التقرير', mode: 'ANCHOR_LEAD' },
];

export interface NewsBroadcastToolsBarProps {
  textStats: { label: string; words: number; chars: number };
  content: string;
  onContentChange: (value: string) => void;
  canEditContent: boolean;
  saving: boolean;
  canUseEditorialAi: boolean;
  assistantOpen?: boolean;
  onOpenAiCopilot: () => void;
  /** Opens the assistant directly on one tool; `fullDiacritics` preselects complete vowelisation. */
  onOpenAiTool?: (mode: AiToolMode, fullDiacritics?: boolean) => void;
  onOpenCgModal: () => void;
  newsItem?: NewsItem | null;
  canCreateRequest: boolean;
  onCreateRequest: (draft: RequestDraft) => void;
  title: string;
  shortTitle: string;
  summary: string;
  priority: NewsPriority;
  locationName: string;
  keywords: string[];
  copiedPrompter: boolean;
  onCopyPrompterText: () => void;
}

export const NewsBroadcastToolsBar: React.FC<NewsBroadcastToolsBarProps> = ({
  textStats,
  content,
  onContentChange,
  canEditContent,
  saving,
  canUseEditorialAi,
  assistantOpen,
  onOpenAiCopilot,
  onOpenAiTool,
  onOpenCgModal,
  newsItem,
  canCreateRequest,
  onCreateRequest,
  title,
  shortTitle,
  summary,
  priority,
  locationName,
  keywords,
  copiedPrompter,
  onCopyPrompterText,
}) => {
  const { isMidone } = useUiStyle();
  const openAssistantMode = React.useContext(AssistantEntryContext);
  const aiToolsRef = React.useRef<HTMLDetailsElement>(null);
  const [aiToolsOpen, setAiToolsOpen] = React.useState(false);

  React.useEffect(() => {
    if (!aiToolsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const el = aiToolsRef.current;
      if (el?.open && event.target instanceof Node && !el.contains(event.target)) {
        el.open = false;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const el = aiToolsRef.current;
      if (event.key === 'Escape' && el?.open) {
        event.preventDefault();
        event.stopPropagation();
        el.open = false;
        el.querySelector<HTMLElement>('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [aiToolsOpen]);

  return (
    <div className="text-slate-800 flex flex-wrap items-center justify-between gap-1 sm:gap-3 border-b border-slate-200 pb-1 sm:pb-3">
      <div className="flex flex-wrap items-center gap-2 sm:gap-6 text-xs">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-blue-50 text-blue-600 rounded-lg">
            <Clock className="w-4 h-4" />
          </div>
          <div>
            <span className="text-xs text-slate-500 block">زمن الإلقاء<span className="hidden sm:inline"> (المقدمة والنص)</span></span>
            <strong className="text-sm tabular-nums text-emerald-700">{textStats.label}</strong>
          </div>
        </div>

        <div className="h-6 w-px bg-slate-200 hidden sm:block" />

        <div>
          <span className="text-xs text-slate-500 block">الكلمات المقروءة:</span>
          <span className="tabular-nums font-bold text-slate-800">
            {countLabel(textStats.words, { one: 'كلمة واحدة', two: 'كلمتان', few: 'كلمات', many: 'كلمة' })}
          </span>
        </div>

        <div className="h-6 w-px bg-slate-200 hidden sm:block" />

        <div>
          <span className="text-xs text-slate-500 block">عدد الأحرف:</span>
          <span className="tabular-nums text-slate-700">
            {countLabel(textStats.chars, { one: 'حرف واحد', two: 'حرفان', few: 'أحرف', many: 'حرفاً' })}
          </span>
        </div>
      </div>

      {/* Broadcast Helper Tools */}
      <div className="editor-text-actions relative flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      {canUseEditorialAi && !isMidone && <AssistantEntry />}
      {canUseEditorialAi && (
        <button type="button" aria-expanded={assistantOpen} onClick={onOpenAiCopilot} disabled={!canEditContent || saving}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 text-sm font-semibold text-blue-800 hover:border-blue-400 aria-expanded:bg-blue-700 aria-expanded:text-white disabled:opacity-40"
          aria-label="المساعد الذكي" aria-description="تحليل نص هذا الخبر وصياغته وتدقيقه"
          title="المساعد الذكي للنص الحالي">
          <Bot className="size-4" aria-hidden="true" />المساعد الذكي للنص
        </button>
      )}
      {canUseEditorialAi && (onOpenAiTool || (isMidone && openAssistantMode)) && (
        <details ref={aiToolsRef} onToggle={(event) => setAiToolsOpen(event.currentTarget.open)} className="min-w-0" data-ai-tools>
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50">
            <Wand2 className="size-4 text-blue-700" aria-hidden="true" /> أدوات النص
          </summary>
          <ul className="absolute start-0 z-20 mt-1 max-h-[60dvh] w-72 max-w-full space-y-0.5 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-1 shadow-lg" aria-label="أدوات الذكاء الاصطناعي">
            {isMidone && openAssistantMode && <>
              <li>
                <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); openAssistantMode('free'); }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-1.5 text-start hover:bg-blue-50 focus-visible:ring-2">
                  <MessagesSquare className="size-4 shrink-0 text-slate-600" aria-hidden="true" />
                  <span><span className="block text-sm font-semibold text-slate-900">الوضع الحر</span><span className="block text-2xs text-slate-600">محادثة مفتوحة مع مساعد مدار</span></span>
                </button>
              </li>
              <li className="border-b border-slate-100 pb-0.5">
                <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); openAssistantMode('proactive'); }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-1.5 text-start hover:bg-blue-50 focus-visible:ring-2">
                  <Sparkles className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
                  <span><span className="block text-sm font-semibold text-slate-900">الوضع الاستباقي</span><span className="block text-2xs text-slate-600">اقتراحات ذكية مبنية على هذا الخبر</span></span>
                </button>
              </li>
            </>}
            {onOpenAiTool && AI_TOOLS.map(tool => <li key={tool.label}>
              <button type="button" disabled={!canEditContent || saving}
                onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); onOpenAiTool(tool.mode, tool.full); }}
                className="block min-h-11 w-full rounded-md px-3 py-1.5 text-start hover:bg-blue-50 focus-visible:ring-2 disabled:opacity-40">
                <span className="block text-sm font-semibold text-slate-900">{tool.label}</span>
                <span className="block text-2xs text-slate-600">{tool.hint}</span>
              </button>
            </li>)}
            <li className="border-t border-slate-100 pt-0.5">
              <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); onOpenCgModal(); }}
                className="block min-h-11 w-full rounded-md px-3 py-1.5 text-start hover:bg-blue-50 focus-visible:ring-2">
                <span className="block text-sm font-semibold text-slate-900">اقتراح الشارات</span>
                <span className="block text-2xs text-slate-600">أسماء وصفات وعناوين شاشة من نص الخبر</span>
              </button>
            </li>
          </ul>
        </details>
      )}
      <details className="min-w-0">
        <summary className="min-h-11 flex items-center gap-2 cursor-pointer text-sm font-semibold text-slate-700 rounded-lg px-2 hover:bg-slate-100">
          <Settings2 className="w-4 h-4" /> أدوات الخبر
        </summary>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <NewsTemplatePicker content={content} onChange={onContentChange} disabled={!canEditContent || saving} />
          <button
            type="button"
            onClick={onOpenCgModal}
            className="flex items-center gap-1.5 min-h-9 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-colors border border-slate-300"
            title="توليد وسوم شارات الجرافيكس التلفزيوني وعناوين الشاشة"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-600" />
            مولد الشارات
          </button>

          {newsItem?.id && canCreateRequest && (
            <button
              type="button"
              onClick={() => onCreateRequest({ link: { kind: 'news', newsId: newsItem.id, title: newsItem.title }, title: '' })}
              className="flex items-center gap-1.5 min-h-9 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-colors border border-slate-300"
              title="طلب مونتاج أو جرافيك أو غيرها لهذا الخبر"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              طلب من قسم
            </button>
          )}

          {newsItem?.id && (
            <ExportMenu
              label="تصدير الخبر"
              items={[
                {
                  id: 'story',
                  label: 'نسخة الخبر',
                  hint: 'البيانات والموجز والنص ومسار الاعتماد (بالنص الحالي في المحرر)',
                  build: () => newsStoryDoc({ ...newsItem, title, shortTitle, summary, content, priority, locationName, keywords }, docContext()),
                },
              ]}
            />
          )}

          <button
            type="button"
            onClick={onCopyPrompterText}
            className="flex items-center gap-1.5 min-h-9 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-colors border border-slate-300"
            title="نسخ نص الملقن المباشر للمذيع"
          >
            {copiedPrompter ? <CheckCircle className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedPrompter ? 'تم نسخ نص الملقن' : 'نسخ للأوتوكيو'}
          </button>
        </div>
      </details>
      </div>
    </div>
  );
};
