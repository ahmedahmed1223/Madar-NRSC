import { normalizeSearchText } from './arabicSearch';

// Select a tool only for an already authorised model. Never infer consent from text.
export function asksForLiveWeb(text: string): boolean {
  const q = normalizeSearchText(text);
  if (/(?:لا تبحث|دون بحث|بدون بحث|لا تستخدم (?:النت|الويب|الانترنت)|دون (?:النت|الويب|انترنت|الانترنت)|بدون (?:النت|الويب|انترنت|الانترنت)|do not search|without (?:web|search)|don t search)/u.test(q)) return false;
  if (/(?:ابحث|فتش|دور لي|ابحثلي|بحث).{0,36} (?:الانترنت|النت|الويب|جوجل|غوغل|قوقل)(?: |$)|\b(?:search (?:the )?(?:web|internet|online)|web search|look .{0,40}up online)\b/u.test(q)) return true;
  const news = '(?:ال)?(?:اخبار|انباء|مستجدات|تطورات|عناوين|احداث|اسعار|طقس|احوال الطقس)';
  return new RegExp('(?:^| )(?:اخر|احدث|ابرز|اهم) ' + news + '(?: |$)|' + news + '.{0,60} (?:اليوم|الان|الحاليه|المباشره|العاجله|الحية|الحيه|هذه الساعه)(?: |$)', 'u').test(q)
    || /\b(?:latest|today s|current|live|breaking|recent) (?:[\p{L}]+ ){0,4}(?:news|headlines|updates|weather|prices)\b|\b(?:news|headlines|weather|prices) (?:today|right now)\b/u.test(q);
}
