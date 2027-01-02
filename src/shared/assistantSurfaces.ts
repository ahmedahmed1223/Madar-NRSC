import { normalizeSearchText } from './arabicSearch';

const broadcastScreens = new Set(['onair', 'on-air', 'studio', 'studio-screen', 'wallboard', 'prompter', 'teleprompter', 'cg-newsroom']);
export const isAssistantBlocked = (screen: string) => broadcastScreens.has(screen);

export const screenGuideQuestion = 'كيف أستخدم هذه الشاشة؟';
export const personalReportQuestion = 'ما إنجازاتي هذا الأسبوع؟';
export const teamReportQuestion = 'ما إنجازات الفريق هذا الأسبوع؟';

export function assistantQuestion(text: string) {
  return normalizeSearchText(text)
    .replace(/^(?:لو سمحت|من فضلك|رجاء|رجاءا) /, '')
    .replace(/^(?:ممكن )?(?:تشرح لي|تشرحلي|اشرح لي|اشرحلي|فهمني) /, '')
    .replace(/^ممكن /, '')
    .replace(/ (?:لو سمحت|من فضلك)$/, '');
}

// The dashboard needs only the kind of context to attach. Full recognition
// runs on the server and in the lazy chat composer, outside the startup bundle.
export const guideOpening = /^(?:دليل|ابحث في (?:الدليل|دليل المستخدم)|كيف|(?:من )?(?:وين|اين)|طريقه|كيفيه|ازاي|شلون)(?: |$)/;
