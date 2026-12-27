import { copyTextToClipboard } from '../../services/clipboard';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Captions, Check, Copy, Flame, Mic, PanelBottom, Wand2, WandSparkles, X } from 'lucide-react';
import { FieldTool } from '../editor/FieldTool';
import { countLabel } from '../../shared/arabicPlural';
import { ProofreadButton } from '../editor/WritingAids';
import { CoverageOverlap } from '../news/CoverageOverlap';

type ContentError = { field: 'title' | 'content'; message: string };

const LEAD_STARTERS = [
  'عاجل: أفادت مصادر رسمية مطلعة...',
  'في تطور لافت، أعلنت السلطات اليوم عن...',
  'كشف بيان صحفي صادر عن الوزارة تفاصيل...',
  'عقدت اليوم جلسة مباحثات موسعة تناولت...',
];

interface NewsStoryFieldsProps {
  focusedWriting?: boolean;
  title: string;
  shortTitle: string;
  summary: string;
  readOnly: boolean;
  canEditContent: boolean;
  canPostReview: boolean;
  isNew: boolean;
  stationId?: string;
  isBreaking: boolean;
  contentError: ContentError | null;
  onTitleChange: (value: string) => void;
  onShortTitleChange: (value: string) => void;
  onSummaryChange: (value: string) => void;
  onApplyProofread: (title: string, summary: string) => void;
  onNoteOnHeadline: (excerpt: string, note: string) => void;
  onSuggest?: (field: 'title' | 'shortTitle' | 'summary') => void;
  onQuick?: (command: '/ملخص' | '/كايران') => void;
  onOpenGraphics?: () => void;
  toolsDisabled?: boolean;
}

export const NewsStoryFields: React.FC<NewsStoryFieldsProps> = ({
  title, shortTitle, summary, readOnly, canEditContent, canPostReview, isNew, stationId, isBreaking, contentError,
  onTitleChange, onShortTitleChange, onSummaryChange, onApplyProofread, onNoteOnHeadline,
  onSuggest, onQuick, onOpenGraphics, toolsDisabled, focusedWriting,
}) => {
  const headlineRef = useRef<HTMLTextAreaElement>(null);
  const [copiedTitle, setCopiedTitle] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [tickerChoice, setTickerChoice] = useState<boolean | null>(null);
  const showTickerPreview = tickerChoice ?? isBreaking;

  useLayoutEffect(() => {
    const el = headlineRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [title, focusedWriting]);

  const handleGenerateShortTitle = () => {
    if (!title.trim()) return;
    onShortTitleChange(title.trim().split(/\s+/).slice(0, 8).join(' '));
  };
  const handleCopyTitle = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!title) return;
    setCopyError(false);
    const copied = await copyTextToClipboard(title, event.currentTarget);
    setCopiedTitle(copied);
    setCopyError(!copied);
    if (copied) setTimeout(() => setCopiedTitle(false), 2000);
  };

  return (
          <div className={`bg-white rounded-2xl border border-slate-200 shadow-2xs ${focusedWriting ? 'p-2 sm:p-3 sm:space-y-2' : 'p-3 sm:p-5 space-y-4'}`}>
            {copyError && <p role="alert" className="text-sm text-red-700">تعذر نسخ العنوان. حدّده وانسخه يدوياً.</p>}
            {/* Title Input */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2">
                <div className="flex items-center gap-1">
                  <label htmlFor="news-headline-input" className="text-xs font-bold text-slate-700">
                    العنوان الرئيسي<span className="max-sm:sr-only"> للمادة الصحفية</span> *
                  </label>
                  {onSuggest && <FieldTool icon={WandSparkles} label="اقتراح عنوان الخبر" disabled={toolsDisabled} onClick={() => onSuggest('title')} />}
                </div>
                <div className={focusedWriting ? 'hidden sm:flex sm:items-center sm:gap-2' : 'flex flex-wrap items-center gap-2'}>
                  <span
                    className={`text-2xs tabular-nums px-2 py-0.5 rounded-md font-semibold transition-colors ${
                      title.length === 0
                        ? 'text-slate-500 bg-slate-100'
                        : title.length < 30
                        ? 'text-amber-700 bg-amber-50 border border-amber-200'
                        : title.length <= 75
                        ? 'text-emerald-700 bg-emerald-50 border border-emerald-200'
                        : 'text-rose-700 bg-rose-50 border border-rose-200'
                    }`}
                  >
                    <bdi dir="ltr">{title.length}/75</bdi> حرف{' '}
                    <span className="max-sm:sr-only">{title.length >= 30 && title.length <= 75 ? '(طول مثالي للبث)' : title.length > 75 ? '(طويل نسبياً)' : ''}</span>
                  </span>
                  {title && (
                    <button
                      type="button"
                      onClick={handleCopyTitle}
                      className="text-2xs text-slate-500 hover:text-blue-600 flex items-center gap-1 bg-slate-100 hover:bg-blue-50 min-h-11 px-3 py-1 rounded transition-colors"
                      title="نسخ العنوان"
                    >
                      {copiedTitle ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                      {copiedTitle ? 'تم النسخ' : 'نسخ'}
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <textarea
                  id="news-headline-input"
                  ref={headlineRef}
                  rows={1}
                  required
                  readOnly={readOnly}
                  value={title}
                  onKeyDown={(e) => {
                    // A headline is one line of copy: Enter does not break it (Ctrl/Cmd+Enter still sends).
                    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) e.preventDefault();
                  }}
                  onChange={(e) => {
                    onTitleChange(e.target.value.replace(/\s*[\r\n]+\s*/g, ' '));
                  }}
                  aria-invalid={contentError?.field === 'title' || undefined}
                  aria-describedby={contentError?.field === 'title' ? 'news-content-error' : undefined}
                  placeholder="اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث..."
                  className="block w-full resize-none overflow-hidden leading-snug pl-12 pr-4 py-3 bg-white border border-slate-300 aria-[invalid=true]:border-rose-500 rounded-xl text-base font-bold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {title && !readOnly && (
                  <button
                    type="button"
                    onClick={() => onTitleChange('')}
                    className="absolute left-1 top-1 grid min-h-11 min-w-11 place-items-center text-slate-500 hover:text-rose-600 rounded-full hover:bg-slate-100"
                    title="مسح العنوان"
                    aria-label="مسح العنوان"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              {contentError?.field === 'title' && (
                <p id="news-content-error" role="alert" className="mt-1.5 text-xs font-bold text-rose-700">
                  {contentError.message}
                </p>
              )}
              {!focusedWriting && !readOnly && isNew && stationId && <CoverageOverlap title={title} stationId={stationId} />}
            </div>

            {/* Short Title & Ticker Simulator */}
            <div hidden={focusedWriting}>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2">
                <div className="flex items-center gap-1">
                  <label htmlFor="news-short-title-input" className="text-xs font-bold text-slate-700">
                    العنوان المختصر <span className="sr-only">للشريط والأوتوكيو</span>
                  </label>
                  {onSuggest && <FieldTool icon={Captions} label="اقتراح عنوان مختصر للشريط" disabled={toolsDisabled} onClick={() => onSuggest('shortTitle')} />}
                  {onOpenGraphics && <FieldTool icon={PanelBottom} label="إعداد شارات الخبر" disabled={toolsDisabled} onClick={onOpenGraphics} />}
                  {onQuick && <FieldTool icon={WandSparkles} label="توليد سريع للكايران" disabled={toolsDisabled} onClick={() => onQuick('/كايران')} />}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-2xs tabular-nums text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                    {countLabel(shortTitle.length, { one: 'حرف واحد', two: 'حرفان', few: 'أحرف', many: 'حرفاً', zero: '0 حرف' })}
                  </span>
                  {(shortTitle || title) && (
                    <button
                      type="button"
                      onClick={() => setTickerChoice(!showTickerPreview)}
                      aria-pressed={showTickerPreview}
                      className="min-h-9 px-2.5 rounded-md text-2xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-transparent aria-pressed:bg-blue-50 aria-pressed:text-blue-700 aria-pressed:border-blue-200"
                    >
                      معاينة الشريط
                    </button>
                  )}
                  {title && !shortTitle && !readOnly && (
                    <button
                      type="button"
                      onClick={handleGenerateShortTitle}
                      className="text-2xs text-blue-600 hover:text-blue-700 font-bold flex items-center gap-1 bg-blue-50 px-2 py-0.5 rounded hover:bg-blue-100 transition-colors"
                    >
                      <Wand2 className="w-3 h-3" />
                      توليد من العنوان
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <input
                  id="news-short-title-input"
                  type="text"
                  value={shortTitle}
                  readOnly={readOnly}
                  onChange={(e) => onShortTitleChange(e.target.value)}
                  placeholder="عنوان مختصر ومكثف لا يتجاوز 10 كلمات..."
                  className="w-full pl-10 pr-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                  maxLength={120}
                />
                {shortTitle && !readOnly && (
                  <button
                    type="button"
                    onClick={() => onShortTitleChange('')}
                    className="absolute left-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-rose-600 rounded-full hover:bg-slate-100"
                    title="مسح العنوان المختصر"
                    aria-label="مسح العنوان المختصر"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Live Ticker Strap Preview Simulator */}
              {(shortTitle || title) && showTickerPreview && (
                <div id="news-ticker-preview" className="theme-fixed mt-2 p-2.5 bg-slate-950 text-white rounded-xl border border-slate-800 shadow-inner flex items-center gap-3 overflow-hidden">
                  <div className="flex items-center gap-1.5 px-2.5 py-1 bg-red-600 text-white font-bold text-2xs rounded tracking-wide shrink-0">
                    <Flame className="w-3 h-3" />
                    شريط الأخبار
                  </div>
                  <div className="text-xs font-bold text-amber-200 truncate flex-1 font-sans">
                    {shortTitle || title}
                  </div>
                </div>
              )}
            </div>

            {/* Summary / Lead Paragraph */}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2">
                <div className="flex items-center gap-1">
                  <label htmlFor="news-summary-textarea" className="text-xs font-bold text-slate-700">
                    المقدمة والملخص الإخباري
                  </label>
                  {onSuggest && <FieldTool icon={Mic} label="اقتراح مقدمة المذيع" disabled={toolsDisabled} onClick={() => onSuggest('summary')} />}
                  {onQuick && <FieldTool icon={WandSparkles} label="توليد سريع لملخص سطرين" disabled={toolsDisabled} onClick={() => onQuick('/ملخص')} />}
                </div>
                <div className={focusedWriting ? 'hidden sm:flex sm:items-center sm:gap-2' : 'flex flex-wrap items-center gap-2'}>
                  <span className="text-2xs tabular-nums text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                    {countLabel((summary.match(/\S+/g) || []).length, { one: 'كلمة واحدة', two: 'كلمتان', few: 'كلمات', many: 'كلمة', zero: '0 كلمة' })}
                  </span>
                  {summary && !readOnly && (
                    <button
                      type="button"
                      onClick={() => onSummaryChange('')}
                      className="inline-flex items-center min-h-6 px-1.5 rounded-md text-2xs text-rose-700 hover:text-rose-800 hover:bg-rose-50"
                      title="مسح الملخص"
                    >
                      مسح
                    </button>
                  )}
                </div>
              </div>

              {!focusedWriting && (canEditContent ? (
                <div className="flex justify-end mb-1">
                  <ProofreadButton value={`${title}\n${summary}`} onFix={(next) => {
                    const [t, ...rest] = next.split('\n');
                    onApplyProofread(t, rest.join('\n'));
                  }} />
                </div>
              ) : canPostReview && (
                <div className="flex justify-end mb-1">
                  <ProofreadButton value={`${title}\n${summary}`} onSuggest={(sg) => onNoteOnHeadline(sg.excerpt, sg.note)} />
                </div>
              ))}
              <textarea
                id="news-summary-textarea"
                rows={focusedWriting ? 2 : 3}
                lang="ar"
                spellCheck
                readOnly={readOnly}
                value={summary}
                onChange={(e) => onSummaryChange(e.target.value)}
                placeholder="يجيب عن الأسئلة الصحفية الستة (من، ماذا، أين، متى، لماذا، كيف)..."
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />

              {/* Quick Lead Templates */}
              {!focusedWriting && !summary && !readOnly && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-2xs text-slate-500 font-bold">بدايات سريعة:</span>
                  {LEAD_STARTERS.map((starter, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onSummaryChange(starter)}
                      className="text-2xs bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 px-2 py-0.5 rounded-md transition-colors border border-slate-200"
                    >
                      {starter.slice(0, 24)}...
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

  );
};
