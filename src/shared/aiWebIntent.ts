import { normalizeSearchText } from './arabicSearch';

export function declinesWebSearch(text: string): boolean {
  const q = normalizeSearchText(text);
  return /(?:لا|ما) (?:تبحث|تفتش|تتصفح)|(?:لا تستخدم|ما تستخدم|بدون|دون) (?:اي )?(?:الرجوع (?:الي |ل)|التصفح في )?(?:ال|ل)?(?:نت|ويب|انترنت|بحث)|(?:do not|don t) (?:search|browse)|without (?:the )?(?:web|search)/u.test(q);
}

// Select a tool only for an already authorised model. Never infer consent from text.
export function asksForLiveWeb(text: string): boolean {
  if (declinesWebSearch(text)) return false;
  const q = normalizeSearchText(text);
  if (/(?:^| )(?:ابحثلي|ابحث|دور لي|فتش) عال(?:نت|ويب|انترنت)(?: |$)|^(?:اهم )?اخبار الساعه(?: |$)/u.test(q)) return true;
  if (/(?:ابحث|فتش|دور لي|ابحثلي|بحث).{0,36} (?:الانترنت|النت|الويب|جوجل|غوغل|قوقل)(?: |$)|\b(?:search (?:the )?(?:web|internet|online)|web search|look .{0,40}up online)\b/u.test(q)) return true;
  const news = '(?:ال)?(?:اخبار|انباء|مستجدات|تطورات|عناوين|احداث|اسعار|طقس|احوال الطقس)';
  return new RegExp('(?:^| )(?:اخر|احدث|ابرز|اهم) ' + news + '(?: |$)|' + news + '.{0,60} (?:اليوم|الان|الحاليه|المباشره|العاجله|الحية|الحيه|هذه الساعه)(?: |$)', 'u').test(q)
    || /\b(?:latest|today s|current|live|breaking|recent) (?:[\p{L}]+ ){0,4}(?:news|headlines|updates|weather|prices)\b|\b(?:news|headlines|weather|prices) (?:today|right now)\b/u.test(q);
}
