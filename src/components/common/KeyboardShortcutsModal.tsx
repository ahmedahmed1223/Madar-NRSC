import React, { useRef, useState } from 'react';
import { matchesQuery } from '../../shared/search';
import { Keyboard, Search, HelpCircle, X } from 'lucide-react';
import { Modal } from './Modal';
import { personalKeyboardLabel, type PersonalKeyboard, type PersonalKeyboardAction } from '../../shared/personalKeyboard';

interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
  bindings?: PersonalKeyboard;
  canCreateNews?: boolean;
  canToggleLiveLock?: boolean;
}

interface ShortcutItem {
  keys: string[];
  action?: PersonalKeyboardAction;
  /** The keys are alternatives (any one of them), not a combination pressed together. */
  either?: boolean;
  description: string;
  category: 'NAVIGATION' | 'EDITORIAL' | 'BROADCAST' | 'GENERAL';
}

const SHORTCUTS: ShortcutItem[] = [
  // General & Navigation
  { keys: ['Ctrl', 'K'], description: 'فتح لوحة الأوامر والبحث الذكي الفوري', category: 'NAVIGATION' },
  { keys: ['?'], action: 'help', description: 'عرض قائمة اختصارات لوحة المفاتيح', category: 'GENERAL' },
  { keys: ['Esc'], description: 'إغلاق أي نافذة منبثقة أو محادثة فرعية مفتوحة', category: 'GENERAL' },
  { keys: ['Tab', 'Shift+Tab'], either: true, description: 'التنقل بين الحقول والإجراءات للأمام والخلف', category: 'GENERAL' },
  { keys: ['←', '→', 'Home', 'End'], either: true, description: 'التنقل بين علامات التبويب حين تكون مركزة', category: 'NAVIGATION' },

  // Editorial & News
  { keys: ['Ctrl', 'Alt', 'N'], action: 'newDraft', description: 'إنشاء خبر أو تقرير صحفي جديد فوراً', category: 'EDITORIAL' },
  { keys: ['Ctrl/Cmd', 'S'], description: 'حفظ الخبر أو قصة النشرة أو تكليف النشرة المفتوح', category: 'EDITORIAL' },
  { keys: ['Ctrl/Cmd', 'Enter'], description: 'إرسال مسودة الخبر للمراجعة، أو اعتماد الخبر قيد المراجعة (بعد التأكيد)، أو قصة النشرة للاعتماد؛ إرسال الرد عند تركيز حقله', category: 'EDITORIAL' },
  { keys: ['Ctrl/Cmd', 'Shift', 'Enter'], description: 'إعادة الخبر قيد المراجعة للكاتب مع سبب', category: 'EDITORIAL' },

  // Broadcast & Studio
  { keys: ['Ctrl', 'Alt', 'L'], description: 'تأكيد تغيير قفل البث المباشر المشترك (يمنع حذف البرامج والحلقات لكل المستخدمين)', category: 'BROADCAST' },
  { keys: ['Space'], description: 'إيقاف / استئناف التمرير التلقائي في الملقن', category: 'BROADCAST' },
];

const CATEGORY_MAP = {
  NAVIGATION: { label: 'التنقل والبحث', color: 'text-blue-600 bg-blue-50 border-blue-200' },
  EDITORIAL: { label: 'التحرير وغرفة الأخبار', color: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  BROADCAST: { label: 'الاستوديو والبث المباشر', color: 'text-violet-600 bg-violet-50 border-violet-200' },
  GENERAL: { label: 'عام والنظام', color: 'text-slate-600 bg-slate-50 border-slate-200' },
};

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ isOpen, onClose, bindings = {}, canCreateNews = true, canToggleLiveLock = true }) => {
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  if (!isOpen) return null;

  const visible = SHORTCUTS.filter(sc => (sc.action !== 'newDraft' || canCreateNews) &&
    (canToggleLiveLock || sc.category !== 'BROADCAST' || !sc.keys.includes('L')));
  const filtered = visible
    .map(sc => sc.action && bindings[sc.action] ? { ...sc, keys: personalKeyboardLabel(sc.action, bindings[sc.action]).split('+') } : sc)
    .filter((sc) => {
    const matchesSearch = matchesQuery(searchQuery, sc.description, sc.keys, sc.keys.join('+'));
    const matchesCategory = selectedCategory === 'ALL' || sc.category === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="اختصارات لوحة المفاتيح والإنتاج السريع"
      subtitle="استخدم الاختصارات لرفع سرعة الاستجابة والتحرير في غرفة الأخبار والاستوديو"
      maxWidth="2xl"
    >
      <div className="space-y-4">
        {/* Search & Filter bar */}
        <div className="flex flex-col gap-3">
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              ref={searchInput}
              type="search"
              aria-label="بحث في اختصارات لوحة المفاتيح"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث عن اختصار أو وظيفة..."
              className="min-h-[44px] w-full ps-9 pe-12 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:bg-white transition-colors text-slate-800 placeholder-slate-500 [&::-webkit-search-cancel-button]:hidden"
              autoFocus
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="مسح بحث الاختصارات"
                title="مسح بحث الاختصارات"
                onClick={() => { setSearchQuery(''); searchInput.current?.focus(); }}
                className="absolute end-0 top-1/2 grid min-h-[44px] min-w-[44px] -translate-y-1/2 place-items-center text-slate-600 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Categories pills */}
          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
            <button
              type="button"
              aria-pressed={selectedCategory === 'ALL'}
              onClick={() => setSelectedCategory('ALL')}
              className={`min-h-11 lg:pointer-fine:min-h-9 px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                selectedCategory === 'ALL'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              الكل ({visible.length})
            </button>
            {(Object.keys(CATEGORY_MAP) as Array<keyof typeof CATEGORY_MAP>).map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={selectedCategory === cat}
                onClick={() => setSelectedCategory(cat)}
                className={`min-h-11 lg:pointer-fine:min-h-9 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  selectedCategory === cat
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {CATEGORY_MAP[cat].label}
              </button>
            ))}
          </div>
        </div>

        {/* Shortcuts list table */}
        <div className="border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100 bg-white">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-xs">
              <Keyboard className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              لم يتم العثور على اختصار يطابق بحثك.
            </div>
          ) : (
            filtered.map((item, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-2 p-3.5 hover:bg-slate-50/80 transition-colors"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span
                    className={`text-2xs font-bold px-2 py-0.5 rounded-md border ${
                      CATEGORY_MAP[item.category].color
                    }`}
                  >
                    {CATEGORY_MAP[item.category].label}
                  </span>
                  <span className="text-xs text-slate-700 font-medium leading-relaxed">{item.description}</span>
                </div>

                <div className="flex flex-wrap items-center gap-1 font-mono" dir="ltr">
                  {item.keys.map((k, kIdx) => (
                    <React.Fragment key={kIdx}>
                      <kbd className="min-w-[28px] text-center px-2 py-1 bg-slate-100 border border-slate-300 rounded-lg text-2xs font-bold text-slate-800 shadow-2xs">
                        {k}
                      </kbd>
                      {kIdx < item.keys.length - 1 && (item.either ? <span className="text-slate-500 text-xs font-sans">أو</span> : <span className="text-slate-500 text-xs">+</span>)}
                    </React.Fragment>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer tip */}
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 flex items-center justify-between gap-2 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-blue-500 shrink-0" />
            <span>
              نصيحة للمذيعين والمحررين: اضغط <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded-md font-mono text-2xs font-bold">?</kbd> في أي وقت لعرض هذه الشاشة.
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 shrink-0 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg text-xs font-semibold text-slate-700 transition-colors lg:pointer-fine:min-h-9"
          >
            إغلاق
          </button>
        </div>
      </div>
    </Modal>
  );
};
