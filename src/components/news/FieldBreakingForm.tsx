import React, { useRef, useState } from 'react';
import { ArrowRight, Flame, MapPin, Mic, Send, FileText } from 'lucide-react';
import type { User } from '../../types';
import { AttachmentsPanel } from '../media/AttachmentsPanel';
import { AiWorkspaceVoice } from '../aiWorkspace/AiWorkspaceVoice';
import { confirmDialog } from '../../services/dialogs';
import { fieldBreakingLineError } from '../../shared/editorialDefaults';
import { useFieldSubmission } from './useFieldSubmission';

interface FieldBreakingFormProps {
  currentUser: User;
  onCancel: () => void;
  onOpenFullEditor?: () => void;
  title: string;
  onTitleChange: (value: string) => void;
  locationName: string;
  onLocationChange: (value: string) => void;
  line: string;
  onLineChange: (value: string) => void;
  mediaIds: string[];
  onMediaChange: (value: string[]) => void;
  dirty: boolean;
  draftStored?: 'saved' | 'failed';
  hasFullOnlyChanges: boolean;
  draftKey: string;
  draftSnapshot: string;
  persistDraft: () => boolean;
  onConfirmed: (snapshot: string) => boolean;
  lineLimit: number;
}

/**
 * «خبر عاجل» from the field, short enough for a phone: headline, place, one line and an
 * optional photo. It goes to review as urgent and alerts whoever may put it on air; the
 * decision to air it stays with them.
 */
export const FieldBreakingForm: React.FC<FieldBreakingFormProps> = ({
  currentUser, onCancel, onOpenFullEditor, title, onTitleChange, locationName, onLocationChange, line,
  onLineChange, mediaIds, onMediaChange, dirty, draftStored, hasFullOnlyChanges,
  draftKey, draftSnapshot, persistDraft, onConfirmed, lineLimit,
}) => {
  const [sending, setSending] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const submitting = useRef(false);
  const { error, setError, pending, savedId, alreadySent, send, forget } = useFieldSubmission(
    currentUser.id, { title, locationName, line, mediaIds },
    { draftKey, draftSnapshot, persistDraft, onConfirmed, hasFullOnlyChanges },
  );
  const [validated, setValidated] = useState(false);
  const titleField = useRef<HTMLInputElement>(null);
  const placeField = useRef<HTMLInputElement>(null);
  const lineField = useRef<HTMLTextAreaElement>(null);
  const invalidTitle = validated && (title.trim().length < 5 || title.length > 200);
  const lineError = fieldBreakingLineError(line, lineLimit);
  const invalidLine = Boolean(lineError && (validated || line.trim()));
  const nextField = (e: React.KeyboardEvent<HTMLInputElement>, field: HTMLElement | null) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    field?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current || pending || alreadySent) return;
    setError(null);
    setValidated(true);
    if (title.trim().length < 5 || title.length > 200) { titleField.current?.focus(); return; }
    if (lineError) { lineField.current?.focus(); return; }
    submitting.current = true;
    try {
      if (hasFullOnlyChanges && !await confirmDialog({
        title: 'إرسال نموذج العاجل فقط',
        message: 'ستبقى حقول المحرر الكامل في المسودة ولن تُرسل مع العاجل.',
        confirmLabel: 'إرسال العاجل فقط',
        cancelLabel: 'متابعة التحرير',
      })) return;
      if (savedId && !await confirmDialog({
        title: 'إرسال خبر جديد؟', message: 'حفظ الخادم النسخة السابقة. سيُرسل التعديل كخبر مستقل.',
        confirmLabel: 'إرسال خبر جديد', cancelLabel: 'متابعة التحرير',
      })) return;
      setSending(true);
      await send();
    } catch (err: any) {
      setError(err?.message || 'تعذر إرسال العاجل');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };

  async function leave() {
    if (sending) return;
    if (dirty && !await confirmDialog({
      title: pending ? 'إغلاق المسودة المحلية؟' : 'إلغاء إنشاء العاجل',
      message: pending ? 'سيستمر إرسال النسخة المعلّقة عند الاتصال. سيُحذف أي تعديل أحدث من هذه المسودة.' :
        'ستُفقد البيانات غير المحفوظة في هذه المسودة.',
      confirmLabel: 'إلغاء الإنشاء', cancelLabel: 'متابعة التحرير', danger: true,
    })) return;
    forget();
    onCancel();
  }

  const field = 'w-full px-3.5 py-3 bg-white border border-slate-300 rounded-xl text-base text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-red-500';

  return (
    <form onSubmit={submit} noValidate className="max-w-xl mx-auto space-y-4" aria-labelledby="field-breaking-title">
      <div className="flex items-center gap-2">
        <button type="button" disabled={sending} onClick={() => void leave()} title="العودة لقائمة الأخبار" aria-label="العودة لقائمة الأخبار" className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-50">
          <ArrowRight className="w-5 h-5" />
        </button>
        <h1 id="field-breaking-title" className="text-lg font-bold text-slate-900 flex items-center gap-2">
          <Flame className="w-5 h-5 text-red-600" />
          خبر عاجل
        </h1>
      </div>
      <p className="text-sm text-slate-600">أرسل المعلومة لمراجعة الديسك. يقرّر المحرّر المخوّل موعد بثّها.</p>

      {pending ? <p role="status" className="text-sm text-amber-800">{pending}</p> :
        savedId ? <p role="status" className="text-sm text-slate-700">{alreadySent
          ? 'حُفظ هذا العاجل. بقيت المسودة المحلية للمراجعة.'
          : 'حُفظت النسخة السابقة. بقيت تعديلاتك الأحدث في المسودة ولم تُرسل.'}</p> :
        draftStored === 'saved' && <p role="status" className="text-xs text-slate-600">حُفظت مسودة على هذا الجهاز فقط، ولم تُرسل.</p>}
      {draftStored === 'failed' && <p role="alert" className="text-sm text-rose-700">تعذر حفظ المسودة على هذا الجهاز. لا تغلق الصفحة قبل إرسالها أو نسخ النص.</p>}

      {error && (
        <p role="alert" className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          {error}
        </p>
      )}

      <div className="text-sm font-bold text-slate-700">
        <label htmlFor="field-breaking-headline">العنوان</label>
        <input id="field-breaking-headline" ref={titleField} onKeyDown={e => nextField(e, placeField.current)} value={title} onChange={(e) => onTitleChange(e.target.value)} required minLength={5} maxLength={200} autoFocus enterKeyHint="next" aria-invalid={invalidTitle} aria-describedby={invalidTitle ? 'field-breaking-headline-error' : undefined} className={`${field} mt-1 font-bold`} placeholder="ما الذي حدث؟" />
        {invalidTitle && <span id="field-breaking-headline-error" className="mt-1 block text-sm text-rose-700">أدخل عنوانًا من 5 إلى 200 حرف.</span>}
      </div>

      <label className="block text-sm font-bold text-slate-700">
        <span className="inline-flex items-center gap-1">
          <MapPin className="w-4 h-4 text-slate-500" /> المكان
        </span>
        <input ref={placeField} onKeyDown={e => nextField(e, lineField.current)} value={locationName} onChange={(e) => onLocationChange(e.target.value)} maxLength={120} enterKeyHint="next" className={`${field} mt-1`} placeholder="المدينة أو الحي" />
      </label>

      <div className="text-sm font-bold text-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="field-breaking-line">سطر واحد</label>
          <button
            type="button"
            disabled={sending}
            onClick={() => setVoiceOpen(open => !open)}
            className="min-h-11 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
            aria-expanded={voiceOpen}
          >
            <Mic className="w-4 h-4" />
            إملاء صوتي
          </button>
        </div>
        {voiceOpen && !sending && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2 font-normal">
            <AiWorkspaceVoice
              locale="ar"
              onDraftFieldBreaking={spoken => {
                const cleanSpoken = spoken.trim();
                if (!cleanSpoken) return;
                const combined = line.trim() ? `${line.trim()} ${cleanSpoken}` : cleanSpoken;
                onLineChange(combined);
              }}
            />
          </div>
        )}
        <textarea id="field-breaking-line" ref={lineField} value={line} onChange={(e) => onLineChange(e.target.value)} required rows={3} aria-invalid={invalidLine} aria-describedby={invalidLine ? 'field-breaking-line-error' : undefined} className={`${field} mt-1`} placeholder="من، ماذا، متى — بجملة واحدة" />
        {lineLimit > 0 && <span dir="ltr" className="block text-xs tabular-nums text-slate-600">{Array.from(line.trim()).length} / {lineLimit}</span>}
        {invalidLine && <span role="alert" id="field-breaking-line-error" className="mt-1 block text-sm text-rose-700">{lineError}</span>}
      </div>

      <div className="rounded-xl border border-slate-200 p-3">
        <AttachmentsPanel mediaIds={mediaIds} onChange={onMediaChange} currentUser={currentUser} title="وسائط (اختيارية)" directUpload readOnly={sending} />
      </div>

      <div className="field-breaking-actions flex flex-wrap items-center gap-2 pt-1">
        <button type="submit" disabled={sending || Boolean(pending) || alreadySent} className="min-h-12 flex-1 basis-full sm:basis-0 inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-base font-bold disabled:opacity-50">
          <Send className="w-5 h-5" />
          {sending ? 'جارٍ الإرسال...' : pending ? 'بانتظار التأكيد' : alreadySent ? 'حُفظ الخبر' : 'إرسال العاجل للمراجعة'}
        </button>
        {onOpenFullEditor && <button type="button" disabled={sending} onClick={onOpenFullEditor} className="min-h-12 inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          <FileText className="w-4 h-4" />
          المحرر الكامل
        </button>}
        <button type="button" disabled={sending} onClick={() => void leave()}
          className="min-h-12 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
          {pending || savedId ? 'إغلاق المسودة' : 'إلغاء إنشاء العاجل'}
        </button>
      </div>
    </form>
  );
};
