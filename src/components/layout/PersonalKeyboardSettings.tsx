import { useId, useState } from 'react';
import type { KeyboardPreferenceResult } from '../../hooks/usePersonalKeyboard';
import { PERSONAL_KEYBOARD_ACTIONS, PERSONAL_KEYBOARD_CODES, PERSONAL_KEYBOARD_NAMES, personalKeyboardLabel,
  type PersonalKeyboard, type PersonalKeyboardAction } from '../../shared/personalKeyboard';

export function PersonalKeyboardSettings({ bindings, canCreateNews, update }: {
  bindings: PersonalKeyboard;
  canCreateNews: boolean;
  update: (action?: PersonalKeyboardAction, value?: string) => KeyboardPreferenceResult;
}) {
  const statusId = useId();
  const [notice, setNotice] = useState('');
  const visible = PERSONAL_KEYBOARD_ACTIONS.filter(action => action !== 'newDraft' || canCreateNews);
  const apply = (action?: PersonalKeyboardAction, value?: string) => {
    const result = update(action, value);
    const owner = PERSONAL_KEYBOARD_ACTIONS.find(other => other !== action && bindings[other] === value);
    setNotice(result === 'saved'
      ? action ? 'حُفظ المفتاح لهذا الحساب على هذا الجهاز.' : 'استُعيدت مفاتيح لوحة المفاتيح الافتراضية.'
      : result === 'conflict' ? owner && visible.includes(owner)
        ? `هذا المفتاح مستخدم بالفعل في «${PERSONAL_KEYBOARD_NAMES[owner]}».`
        : 'هذا المفتاح مستخدم بالفعل.'
      : result === 'reserved' ? 'هذا المفتاح غير متاح للتخصيص.'
      : 'تعذّر حفظ المفتاح على هذا الجهاز. لم يتغيّر الاختصار.');
  };

  return <fieldset className="mt-2 grid gap-2 border-t border-slate-200 px-2 pt-2">
    <legend className="px-1 text-sm font-semibold text-slate-800">اختصارات لوحة المفاتيح</legend>
    <p className="text-xs text-slate-600">على هذا الجهاز فقط. لا تعمل هذه المفاتيح داخل حقول الكتابة أو النوافذ المفتوحة.</p>
    {visible.map(action => <label key={action} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs font-semibold text-slate-700">
      <span>{PERSONAL_KEYBOARD_NAMES[action]}</span>
      <select value={bindings[action] || ''} onChange={event => apply(action, event.target.value)} aria-describedby={statusId}
        className="min-h-11 max-w-full rounded-lg border border-slate-300 bg-white px-2 font-normal text-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600">
        <option value="">افتراضي · {personalKeyboardLabel(action)}</option>
        {PERSONAL_KEYBOARD_CODES.map(code => <option key={code} value={code}>{personalKeyboardLabel(action, code)}</option>)}
      </select>
    </label>)}
    <button type="button" className="min-h-11 justify-self-start rounded-md px-1 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
      onClick={() => apply()} disabled={!Object.keys(bindings).length}>استعادة مفاتيحي الافتراضية</button>
    <p id={statusId} role="status" className="text-xs text-slate-700">{notice}</p>
  </fieldset>;
}
