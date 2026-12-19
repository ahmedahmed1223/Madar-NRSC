import React, { useEffect, useRef, useState } from 'react';
import { Tv, Copy, Check, Sparkles } from 'lucide-react';
import { Modal } from '../common/Modal';
import { createCopilotCaller } from '../../services/copilot';
import { apiFetch } from '../../services/http';
import { buildCopilotRequest, type AiProviderId } from '../../shared/aiReview';

interface LowerThirdGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertTag: (tag: string) => void;
  defaultTitle?: string;
  tickerTitle?: string;
  storyContent?: string;
  /** Sends the lower third to the graphics desk as a request. */
  onSendToGraphics?: (tag: string) => void;
}

type LowerThirdsAiResult = {
  type: 'LOWER_THIRDS';
  guestTags: { name: string; title: string }[];
  topicStraps: { headline: string; subline: string }[];
  breakingTicker: string;
  locationTag: { reporter: string; location: string } | null;
};

export const LowerThirdGeneratorModal: React.FC<LowerThirdGeneratorModalProps> = ({
  isOpen,
  onClose,
  onInsertTag,
  defaultTitle = '',
  tickerTitle,
  storyContent = '',
  onSendToGraphics,
}) => {
  const [activeTab, setActiveTab] = useState<'GUEST' | 'HEADLINE' | 'LOCATION' | 'BREAKING'>('GUEST');

  // Guest Aston
  const [guestName, setGuestName] = useState('');
  const [guestTitle, setGuestTitle] = useState('');
  const [guestOrg, setGuestOrg] = useState('');

  // Headline Aston
  const [draftHeadline, setHeadlineText] = useState<string>();
  const headlineText = draftHeadline ?? tickerTitle ?? defaultTitle;
  useEffect(() => {
    if (isOpen && tickerTitle !== undefined) setActiveTab('HEADLINE');
  }, [isOpen, tickerTitle]);
  const [subHeadlineText, setSubHeadlineText] = useState('');

  // Location / Reporter Aston
  const [reporterName, setReporterName] = useState('');
  const [locationCity, setLocationCity] = useState('');
  const [locationCountry, setLocationCountry] = useState('');

  // Breaking Aston
  const [breakingText, setBreakingText] = useState(defaultTitle || '');

  const [copied, setCopied] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiSuggestions, setAiSuggestions] = useState<LowerThirdsAiResult | null>(null);
  const aiAbort = useRef<AbortController | null>(null);
  const [callCopilot] = useState(createCopilotCaller);
  useEffect(() => () => aiAbort.current?.abort(), []);

  const extractLowerThirds = async () => {
    if (aiAbort.current) return;
    const controller = new AbortController();
    aiAbort.current = controller;
    setAiBusy(true);
    setAiError('');
    try {
      const status = await apiFetch<{
        defaultProvider: AiProviderId | null;
        providers: { id: AiProviderId; model: string }[];
        featureProviders?: Record<string, { provider: AiProviderId; model: string } | null | undefined>;
        featurePolicyRevision?: string;
      }>('/api/v1/ai/status?workspace=newsroom', { signal: controller.signal });
      const route = status.featureProviders?.LOWER_THIRDS;
      if (route === null) {
        setAiError('استخراج الشارات الذكي معطّل في إعدادات الخدمة.');
        return;
      }
      const provider = route?.provider ?? status.defaultProvider ?? '';
      if (!provider) {
        setAiError('لا يوجد مزوّد ذكاء اصطناعي متاح للاستخراج.');
        return;
      }
      const payload = buildCopilotRequest({
        mode: 'LOWER_THIRDS',
        provider,
        localOnly: false,
        title: defaultTitle,
        content: storyContent,
      });
      if (!payload) return;
      const response = await callCopilot<{ data: LowerThirdsAiResult }>({
        ...payload,
        workspace: 'newsroom',
        featurePolicyRevision: status.featurePolicyRevision,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (response.data?.type !== 'LOWER_THIRDS') {
        setAiError('لم تُرجع الخدمة بيانات شارات صالحة.');
        return;
      }
      setAiSuggestions(response.data);
    } catch (err) {
      if (!controller.signal.aborted) {
        setAiError(err instanceof Error ? err.message : 'تعذّر استخراج الشارات من نص الخبر.');
      }
    } finally {
      if (aiAbort.current === controller) {
        aiAbort.current = null;
        setAiBusy(false);
      }
    }
  };

  // Generate Tag
  const generateTag = () => {
    switch (activeTab) {
      case 'GUEST': {
        const fullTitle = [guestTitle, guestOrg].filter(Boolean).join(' - ');
        return `[CG_GUEST: ${guestName || 'اسم الضيف'} | ${fullTitle || 'الوظيفة والمؤسسة'}]`;
      }
      case 'HEADLINE':
        return `[CG_TOPIC: ${headlineText || 'العنوان الرئيسي'} ${subHeadlineText ? `| ${subHeadlineText}` : ''}]`;
      case 'LOCATION': {
        const loc = [locationCity, locationCountry].filter(Boolean).join(' - ');
        return `[CG_LIVE: ${reporterName || 'المراسل'} | ${loc || 'الموقع'}]`;
      }
      case 'BREAKING':
        return `[CG_BREAKING: ${breakingText || 'نص الخبر العاجل'}]`;
    }
  };

  const tagResult = generateTag();

  const handleCopy = () => {
    navigator.clipboard.writeText(tagResult);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleInsert = () => {
    onInsertTag(tagResult);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="مولد شارات الجرافيكس والشريط الإخباري"
      maxWidth="lg"
    >
      <div className="space-y-5 text-right">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500 leading-relaxed flex-1">
            توليد نصوص الشارات بصيغة موحدة يدرجها فني الجرافيكس في نظام الشارات لديكم. لا يرتبط النظام آلياً بأجهزة الجرافيكس.
          </p>
          {(defaultTitle.trim() || storyContent.trim()) && (
            <button
              type="button"
              disabled={aiBusy}
              onClick={() => void extractLowerThirds()}
              className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 text-xs font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {aiBusy ? 'جارٍ الاستخراج…' : 'استخراج ذكي من نص الخبر'}
            </button>
          )}
        </div>
        {aiError && <p role="alert" className="text-xs font-semibold text-rose-700">{aiError}</p>}
        {aiSuggestions && (
          <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs" aria-label="شارات مقترحة من النص">
            <div className="flex items-center justify-between">
              <strong className="text-blue-950">مقترحات الشارات للمراجعة</strong>
              <button type="button" className="text-slate-600 hover:underline" onClick={() => setAiSuggestions(null)}>إغلاق المقترحات</button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {aiSuggestions.guestTags.map((g, idx) => (
                <button key={`g-${idx}`} type="button" className="min-h-9 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-right hover:bg-blue-100"
                  onClick={() => { setGuestName(g.name); setGuestTitle(g.title); setGuestOrg(''); setActiveTab('GUEST'); }}>
                  <strong>{g.name}</strong>{g.title ? ` · ${g.title}` : ''}
                </button>
              ))}
              {aiSuggestions.topicStraps.map((t, idx) => (
                <button key={`t-${idx}`} type="button" className="min-h-9 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-right hover:bg-blue-100"
                  onClick={() => { setHeadlineText(t.headline); setSubHeadlineText(t.subline); setActiveTab('HEADLINE'); }}>
                  <strong>عنوان:</strong> {t.headline}{t.subline ? ` (${t.subline})` : ''}
                </button>
              ))}
              {aiSuggestions.locationTag && (
                <button type="button" className="min-h-9 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-right hover:bg-blue-100"
                  onClick={() => { setReporterName(aiSuggestions.locationTag?.reporter || ''); setLocationCity(aiSuggestions.locationTag?.location || ''); setLocationCountry(''); setActiveTab('LOCATION'); }}>
                  <strong>مراسل:</strong> {aiSuggestions.locationTag.reporter} · {aiSuggestions.locationTag.location}
                </button>
              )}
              {aiSuggestions.breakingTicker && (
                <button type="button" className="min-h-9 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-right text-red-900 hover:bg-red-50"
                  onClick={() => { setBreakingText(aiSuggestions.breakingTicker); setActiveTab('BREAKING'); }}>
                  <strong>عاجل:</strong> {aiSuggestions.breakingTicker}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Tab Selection */}
        <div className="flex border-b border-slate-200 gap-1 pb-1">
          <button
            type="button"
            onClick={() => setActiveTab('GUEST')}
            className={`px-3 py-2 text-xs font-bold rounded-lg transition-colors ${
              activeTab === 'GUEST'
                ? 'bg-blue-50 text-blue-600'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            شارة الضيف
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('HEADLINE')}
            className={`px-3 py-2 text-xs font-bold rounded-lg transition-colors ${
              activeTab === 'HEADLINE'
                ? 'bg-blue-50 text-blue-600'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            عنوان الموضوع
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('LOCATION')}
            className={`px-3 py-2 text-xs font-bold rounded-lg transition-colors ${
              activeTab === 'LOCATION'
                ? 'bg-blue-50 text-blue-600'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            المراسل الميداني
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('BREAKING')}
            className={`px-3 py-2 text-xs font-bold rounded-lg transition-colors ${
              activeTab === 'BREAKING'
                ? 'bg-red-50 text-red-600'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            شريط عاجل
          </button>
        </div>

        {/* Tab Content */}
        {activeTab === 'GUEST' && (
          <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <label htmlFor="cg-guest-name" className="block text-xs font-bold text-slate-700 mb-1">اسم الضيف كاملاً *</label>
              <input
                id="cg-guest-name"
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="مثال: د. عبد الله بن خالد الشمري"
                className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-semibold"
              />
              {guestName.trim() && (
                <p className="mt-1 text-2xs text-slate-600">
                  <bdi dir="ltr">{[...guestName.trim()].length}</bdi> حرفًا
                  {[...guestName.trim()].length > 45 && <span className="ms-2 font-semibold text-amber-800">سطر طويل على الشاشة — يُفضّل اختصاره</span>}
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cg-guest-title" className="block text-xs font-bold text-slate-700 mb-1">الصفة أو اللقب التحريري</label>
                <input
                  id="cg-guest-title"
                  type="text"
                  value={guestTitle}
                  onChange={(e) => setGuestTitle(e.target.value)}
                  placeholder="مثال: باحث أول في العلاقات الدولية"
                  className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {guestTitle.trim() && (
                  <p className="mt-1 text-2xs text-slate-600">
                    <bdi dir="ltr">{[...guestTitle.trim()].length}</bdi> حرفًا
                    {[...guestTitle.trim()].length > 65 && <span className="ms-2 font-semibold text-amber-800">يُفضّل اختصاره</span>}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="cg-guest-org" className="block text-xs font-bold text-slate-700 mb-1">المؤسسة أو جهة العمل</label>
                <input
                  id="cg-guest-org"
                  type="text"
                  value={guestOrg}
                  onChange={(e) => setGuestOrg(e.target.value)}
                  placeholder="مثال: مركز الدراسات الاستراتيجية"
                  className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {guestOrg.trim() && (
                  <p className="mt-1 text-2xs text-slate-600">
                    <bdi dir="ltr">{[...guestOrg.trim()].length}</bdi> حرفًا
                    {[...guestOrg.trim()].length > 65 && <span className="ms-2 font-semibold text-amber-800">يُفضّل اختصاره</span>}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'HEADLINE' && (
          <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <label htmlFor="cg-headline-text" className="block text-xs font-bold text-slate-700 mb-1">العنوان الرئيسي للشريط *</label>
              <input
                id="cg-headline-text"
                type="text"
                value={headlineText}
                onChange={(e) => setHeadlineText(e.target.value)}
                placeholder="مثال: قمة الرياض للطاقة والمناخ"
                className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-bold"
              />
              {headlineText.trim() && (
                <p className="mt-1 text-2xs text-slate-600">
                  <bdi dir="ltr">{[...headlineText.trim()].length}</bdi> حرفًا
                  {[...headlineText.trim()].length > 45 && <span className="ms-2 font-semibold text-amber-800">سطر طويل على الشاشة — يُفضّل اختصاره</span>}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="cg-subheadline-text" className="block text-xs font-bold text-slate-700 mb-1">السطر الثاني (فرعي / تفاصيل)</label>
              <input
                id="cg-subheadline-text"
                type="text"
                value={subHeadlineText}
                onChange={(e) => setSubHeadlineText(e.target.value)}
                placeholder="مثال: اتفاقيات استراتيجية لخفض الانبعاثات الكربونية"
                className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
              {subHeadlineText.trim() && (
                <p className="mt-1 text-2xs text-slate-600">
                  <bdi dir="ltr">{[...subHeadlineText.trim()].length}</bdi> حرفًا
                  {[...subHeadlineText.trim()].length > 65 && <span className="ms-2 font-semibold text-amber-800">يُفضّل اختصاره</span>}
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'LOCATION' && (
          <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <label htmlFor="cg-reporter-name" className="block text-xs font-bold text-slate-700 mb-1">اسم المراسل الميداني</label>
              <input
                id="cg-reporter-name"
                type="text"
                value={reporterName}
                onChange={(e) => setReporterName(e.target.value)}
                placeholder="مثال: أحمد المنصور"
                className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-semibold"
              />
              {reporterName.trim() && (
                <p className="mt-1 text-2xs text-slate-600">
                  <bdi dir="ltr">{[...reporterName.trim()].length}</bdi> حرفًا
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cg-location-city" className="block text-xs font-bold text-slate-700 mb-1">المدينة / العاصمة</label>
                <input
                  id="cg-location-city"
                  type="text"
                  value={locationCity}
                  onChange={(e) => setLocationCity(e.target.value)}
                  placeholder="مثال: جنيف"
                  className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {locationCity.trim() && (
                  <p className="mt-1 text-2xs text-slate-600"><bdi dir="ltr">{[...locationCity.trim()].length}</bdi> حرفًا</p>
                )}
              </div>
              <div>
                <label htmlFor="cg-location-country" className="block text-xs font-bold text-slate-700 mb-1">الدولة أو المقر</label>
                <input
                  id="cg-location-country"
                  type="text"
                  value={locationCountry}
                  onChange={(e) => setLocationCountry(e.target.value)}
                  placeholder="مثال: سويسرا (مقر الأمم المتحدة)"
                  className="min-h-11 w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                {locationCountry.trim() && (
                  <p className="mt-1 text-2xs text-slate-600"><bdi dir="ltr">{[...locationCountry.trim()].length}</bdi> حرفًا</p>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'BREAKING' && (
          <div className="space-y-3 bg-red-50/50 p-4 rounded-xl border border-red-200">
            <div>
              <label htmlFor="cg-breaking-text" className="block text-xs font-bold text-red-900 mb-1">نص الخبر العاجل في الشريط السفلي *</label>
              <textarea
                id="cg-breaking-text"
                rows={3}
                value={breakingText}
                onChange={(e) => setBreakingText(e.target.value)}
                placeholder="اكتب جملة الخبر العاجل بوضوح واختصار..."
                className="min-h-24 w-full px-3.5 py-2.5 bg-white border border-red-300 rounded-xl text-sm leading-relaxed text-slate-800 placeholder:text-red-300 focus:outline-hidden focus:ring-2 focus:ring-red-500 focus:border-red-500 transition-all"
              />
              {breakingText.trim() && (
                <p className="mt-1 text-2xs text-slate-600">
                  <bdi dir="ltr">{[...breakingText.trim()].length}</bdi> حرفًا
                  {[...breakingText.trim()].length > 110 && <span className="ms-2 font-semibold text-amber-800">نص عاجل طويل — يُفضّل اختصاره للشريط السفلي</span>}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Live Broadcast Preview Screen */}
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
            <Tv className="w-4 h-4 text-slate-500" />
            معاينة شارة البث على شاشة التلفزيون
          </label>
          <div className="theme-fixed relative h-28 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 rounded-xl overflow-hidden p-3 flex flex-col justify-end border border-slate-700 shadow-inner">
            <div className="absolute top-2 end-3 flex items-center gap-1.5 text-2xs font-mono text-slate-200 font-bold">
              <span dir="ltr">1080p50 HD</span>
            </div>

            {/* Simulated Lower Third */}
            <div className="bg-slate-950/90 border-s-4 border-blue-600 px-3 py-2 rounded-e-lg max-w-md shadow-2xl">
              {activeTab === 'GUEST' && (
                <>
                  <div className="text-white text-xs font-bold tracking-wide">
                    {guestName || 'اسم الضيف الكريم'}
                  </div>
                  <div className="text-blue-400 text-2xs font-semibold mt-0.5">
                    {[guestTitle, guestOrg].filter(Boolean).join(' - ') || 'الوظيفة أو التخصص والمؤسسة'}
                  </div>
                </>
              )}

              {activeTab === 'HEADLINE' && (
                <>
                  <div className="text-white text-xs font-bold tracking-wide">
                    {headlineText || 'العنوان الرئيسي للموضوع'}
                  </div>
                  {subHeadlineText && (
                    <div className="text-slate-300 text-2xs mt-0.5">{subHeadlineText}</div>
                  )}
                </>
              )}

              {activeTab === 'LOCATION' && (
                <>
                  <div className="text-white text-xs font-bold tracking-wide flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    {reporterName || 'مراسلنا الميداني'}
                  </div>
                  <div className="text-slate-300 text-2xs mt-0.5">
                    {[locationCity, locationCountry].filter(Boolean).join(' - ') || 'العاصمة - الدولة'}
                  </div>
                </>
              )}

              {activeTab === 'BREAKING' && (
                <div className="text-red-400 text-xs font-bold flex items-center gap-1.5">
                  <span className="bg-red-600 text-white px-1.5 py-0.5 rounded text-2xs">عاجل</span>
                  <span className="text-white">{breakingText || 'نص الخبر العاجل'}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Tag String & Insert/Copy */}
        <div className="theme-fixed bg-slate-900 text-slate-100 p-3 rounded-xl font-mono text-xs flex items-center justify-between gap-2 border border-slate-700">
          <span className="truncate text-blue-300 font-bold">{tagResult}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-colors text-2xs"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'تم النسخ' : 'نسخ الوسم'}
            </button>
            <button
              type="button"
              onClick={handleInsert}
              className="flex items-center gap-1 px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors text-2xs font-bold"
            >
              <Sparkles className="w-3.5 h-3.5" />
              إدراج في المحرر
            </button>
            {onSendToGraphics && (
              <button
                type="button"
                onClick={() => {
                  onSendToGraphics(tagResult);
                  onClose();
                }}
                className="flex items-center gap-1 px-3 py-1 bg-violet-600 hover:bg-violet-700 text-white rounded-lg transition-colors text-2xs font-bold"
              >
                إرسال لقسم الجرافيك
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
