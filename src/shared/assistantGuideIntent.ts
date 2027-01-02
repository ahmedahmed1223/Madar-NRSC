import { normalizeSearchText } from './arabicSearch';

export const screenGuideQuestion = 'كيف أستخدم هذه الشاشة؟';

// Only explicit guide commands belong to local help. Ordinary "how" questions still go to the selected chat.
export function localGuideRequest(question: string) {
  if (question.length > 160) return false;
  return /^(?:دليل(?: |$)|ابحث في الدليل(?: |$)|كيف (?:استخدم هذه الشاشه|.+ في مدار)$)/.test(normalizeSearchText(question));
}

export function screenGuideQuery(query: string) {
  return query === 'هذه الشاشه' || query === 'استخدم هذه الشاشه';
}
