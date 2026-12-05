import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ClipboardPlus, LayoutTemplate } from 'lucide-react';
import { Modal } from '../common/Modal';
import { AssignmentStepHeading, type AssignmentStep } from '../tasks/TaskAssignmentWizard';

export type CardCreationMode = 'template' | 'free';

export function CardAssignmentModePicker({ open, hasTemplates, onClose, onChoose }: {
  open: boolean;
  hasTemplates: boolean;
  onClose: () => void;
  onChoose: (mode: CardCreationMode) => void;
}) {
  const choice = 'flex min-h-16 items-center gap-3 rounded-xl border border-slate-300 p-3 text-start font-semibold hover:bg-blue-50 disabled:opacity-50';
  return <Modal isOpen={open} onClose={onClose} title="معالج التكليف">
    <div className="grid gap-3">
      <button type="button" className={choice} disabled={!hasTemplates} onClick={() => onChoose('template')}>
        <LayoutTemplate size={20} className="shrink-0 text-blue-700" aria-hidden="true" />
        <span>استخدام قالب<span className="block text-sm font-normal text-slate-600">{hasTemplates ? 'ابدأ بخطوات وإعدادات سير عمل منشور.' : 'لا توجد قوالب منشورة متاحة لحسابك.'}</span></span>
      </button>
      <button type="button" className={choice} onClick={() => onChoose('free')}>
        <ClipboardPlus size={20} className="shrink-0 text-blue-700" aria-hidden="true" />
        <span>الوضع الحر<span className="block text-sm font-normal text-slate-600">حدّد تفاصيل التكليف وأضف خطواته بنفسك.</span></span>
      </button>
    </div>
  </Modal>;
}

export function useCardAssignmentWizard(open: boolean) {
  const [step, setStep] = useState<AssignmentStep>(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  useEffect(() => {
    if (!open) setStep(0);
  }, [open]);
  useEffect(() => {
    if (open && focusStep.current) {
      focusStep.current = false;
      headingRef.current?.focus();
      headingRef.current?.scrollIntoView({ block: 'start' });
    }
  }, [open, step]);
  const go = (next: AssignmentStep) => {
    focusStep.current = true;
    setStep(next);
  };
  return { step, heading: <AssignmentStepHeading step={step} headingRef={headingRef} />, go };
}

export function CardAssignmentNavigation({ step, go, canContinue }: {
  step: AssignmentStep;
  go: (step: AssignmentStep) => void;
  canContinue: boolean;
}) {
  return <>
    {step > 0 && <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 px-3 font-semibold"
      onClick={() => go(step === 2 ? 1 : 0)}><ArrowRight size={16} aria-hidden="true" />السابق</button>}
    {step < 2 && <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50"
      disabled={!canContinue} onClick={event => {
        const invalid = Array.from(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('input:invalid') ?? [])
          .find(input => !input.closest('[hidden]'));
        if (invalid) invalid.reportValidity();
        else go(step === 0 ? 1 : 2);
      }}>
      {step === 0 ? 'التالي' : 'مراجعة التكليف'}<ArrowLeft size={16} aria-hidden="true" />
    </button>}
  </>;
}
