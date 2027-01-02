import { normalizeSearchText } from './arabicSearch';

export const screenGuideQuestion = 'كيف أستخدم هذه الشاشة؟';

// Match whole procedures only. A creative prompt about a story or a sports
// achievement must stay in chat. Both entry points use the same local intent.
const procedures: [RegExp, string][] = [
  [/^(?:انشي|انشاء|اعمل|اضيف|افتح) سجل (?:ال)?عمل(?: جديد)?$/, 'إضافة إنجاز'],
  [/^(?:(?:اعمل|اسجل|اضيف|اكتب|ادخل|ارفع|احفظ|تسجيل|اضافه|عمل|ادخال) (?:ال)?انجاز(?:ي|ا)?(?: جديد)?|سجل العمل)$/, 'إضافة إنجاز'],
  [/^(?:اطلب|اقدم|طلب|تقديم|اعمل)(?: طلب)? اجازه$/, 'طلب إجازة'],
  [/^(?:اخصص|اغير|تخصيص|ارتب) (?:القايمه|القائمه) المبسطه$/, 'تخصيص القائمة المبسطة'],
  [/^(?:الاقي |اجد |افتح |اضبط )?(?:ال)?اعدادات العامه$/, 'أجد الإعدادات العامة'],
  [/^(?:ارفع|رفع|اضيف) (?:ملف|فيديو)(?: في المكتبه| الي المكتبه)?$/, 'رفع فيديو'],
  [/^(?:استلم|استلام) (?:ال)?تكليف$/, 'استلام تكليف'],
  [/^(?:انشي|انشئ|اعمل|افتح|اضيف) مشروع(?: جديد)?$/, 'مشاريعي'],
  [/^(?:اسلم|تسليم) (?:ال)?ورديه$/, 'تسليم الوردية'],
  [/^(?:اطلب|طلب|اعمل طلب) (?:ال)?مونتاج$/, 'أطلب المونتاج'],
  [/^(?:الاقي |اجد |اشوف |اعرض )?(?:ال)?انجازات(?:ي)? السابقه$/, 'تصفية الإنجازات السابقة'],
  [/^(?:اتابع|اراجع|اشوف) انجازات (?:ال)?موظف$/, 'أتابع إنجازات موظف'],
  [/^(?:الاقي |اجد |اشوف )?مهامي$/, 'أجد مهامي'],
  [/^(?:اكتب|اضيف|انشي|اعمل) خبر(?:ا)?(?: جديد)?$/, 'كتابة خبر'],
];

export function guideProcedure(normalized: string) {
  const match = /^(?:كيف|وين|اين|طريقه|كيفيه|ازاي|شلون)(?: (?:بدي|ممكن|اقدر))? (.+)$/.exec(normalized);
  if (!match) return;
  const subject = match[1].replace(/ (?:في|علي|ب) (?:برنامج )?مدار$/, '').replace(/^ب(?=سجل|ضيف|عمل|قدم|طلب|لاقي|رفع|فتح)/,'ا');
  const phrase = procedures.find(([pattern]) => pattern.test(subject))?.[1];
  if (phrase) return normalizeSearchText(phrase);
}

export function localGuideRequest(question: string) {
  if (question.length > 160) return false;
  const normalized = normalizeSearchText(question);
  return /^(?:دليل(?: |$)|ابحث في الدليل(?: |$)|كيف (?:استخدم هذه الشاشه|.+ في مدار)$)/.test(normalized) || !!guideProcedure(normalized);
}

export function screenGuideQuery(query: string) {
  return query === 'هذه الشاشه' || query === 'استخدم هذه الشاشه';
}
