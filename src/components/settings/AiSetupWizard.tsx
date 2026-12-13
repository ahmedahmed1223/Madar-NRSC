import { useId, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import './AiSetupWizard.css';

type SetupTarget = 'ai-providers' | 'ai-service' | 'ai-connection' | 'ai-accounts';

type SetupProps = {
  encrypted: boolean | undefined;
  generationEnabled: boolean | undefined;
  catalogEnabled: boolean | undefined;
  hasUsableProvider?: boolean;
  onOpen: (step: SetupTarget) => void;
};

type Step = {
  target: SetupTarget;
  label: string;
  status: string;
  available: boolean;
};

const stepNumbers = ['١', '٢', '٣'];

export function AiSetupWizard({ encrypted, generationEnabled, catalogEnabled, hasUsableProvider, onOpen }: SetupProps) {
  const headingId = useId();
  const checklistId = useId();
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState<number>();
  const credentialsTarget = catalogEnabled === false ? 'ai-service' : encrypted === false ? 'ai-accounts' : 'ai-providers';
  const steps: [Step, Step, Step] = [
    {
      target: credentialsTarget,
      label: 'إعداد بيانات اعتماد المزوّد',
      status: catalogEnabled === false ? 'إدارة المزوّدين معطّلة' : encrypted === false ? 'خزنة المفاتيح تحتاج تهيئة الخادم' :
        hasUsableProvider === true ? 'يوجد اتصال مضبوط' : hasUsableProvider === false ? 'بانتظار إضافة اتصال' : 'جارٍ التحقق',
      available: hasUsableProvider === true && credentialsTarget === 'ai-providers',
    },
    { target: 'ai-connection', label: 'فحص الاتصال',
      status: hasUsableProvider === true ? 'متاح عند الطلب' : hasUsableProvider === false ? 'أضف اتصالًا أولًا' : 'فحص عند الطلب',
      available: hasUsableProvider === true },
    {
      target: 'ai-service',
      label: 'ضبط سياسات وميزات المساعد',
      status: generationEnabled === true ? 'التوليد مفعّل' : generationEnabled === false ? 'التوليد معطّل' : 'الحالة غير معروفة',
      available: generationEnabled === true,
    },
  ];
  const next = hasUsableProvider === true ? 1 : 0;
  const open = (index: number) => {
    setSelected(index);
    onOpen(steps[index].target);
  };

  return <section className={'ai-setup-wizard' + (expanded ? '' : ' is-collapsed')} dir="rtl" aria-labelledby={headingId}>
    <div className="sage-header">
      <h2 className="sage-title" id={headingId}>الإعداد الأولي</h2>
      <button type="button" className="sage-toggle-btn" aria-expanded={expanded} aria-controls={checklistId}
        onClick={() => setExpanded(value => !value)}>{expanded ? 'إخفاء الخطوات' : 'عرض الخطوات'}</button>
    </div>
    <ol className="checklist" id={checklistId} hidden={!expanded}>
      {steps.map((step, index) => <li className="checklist-item" key={step.label}>
        <span className="checklist-rule" aria-hidden="true" />
        <button type="button"
          className={'checklist-row' + ((selected ?? next) === index ? ' is-selected' : '')}
          aria-controls={'settings-panel-' + step.target}
          onClick={() => open(index)}>
          <span className="row-main">
            <span aria-hidden="true" className={'step-badge' + (step.available ? ' is-available' : '')}>{stepNumbers[index]}</span>
            <span className="row-label">{step.label}</span>
          </span>
          <span className="row-meta">
            <span className={'status-chip ' + (step.available ? 'is-available' : 'is-pending')}>
              {step.available && <span className="status-dot" aria-hidden="true" />}
              {step.status}
            </span>
            <ArrowLeft className="row-arrow" strokeWidth={1.75} aria-hidden="true" />
          </span>
        </button>
      </li>)}
    </ol>
    <div className="sage-footer" hidden={!expanded}>
      <p className="mb-2 text-xs text-slate-600">يتضمن قسم «ضبط سياسات وميزات المساعد» أنماط تهيئة جاهزة للتشغيل السحابي أو الهجين أو المحلي المستقبلي.</p>
      <button type="button" className="sage-action-bar" onClick={() => open(next)}>
        {next === 1 ? 'تابع إلى فحص الاتصال' :
          credentialsTarget === 'ai-accounts' ? 'افتح ربط الحسابات' :
          credentialsTarget === 'ai-service' ? 'افتح إعدادات الخدمة' : 'ابدأ بإعداد المزوّد'}
        <ArrowLeft strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  </section>;
}
