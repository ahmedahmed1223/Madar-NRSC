import { buildCopilotRequest, type AiProviderId } from './aiReview';
import { countWords, readingSeconds } from './readTime';

export const fieldCommands = {
  '/مقدمة-مذيع': { mode: 'ANCHOR_LEAD', label: 'مقدمة المذيع', instruction: 'اكتب مقدمتين قصيرتين تلائمان قراءة الاستوديو.' },
  '/اختصار-للهواء': { mode: 'BROADCAST_FORMAT', label: 'متن الخبر', instruction: 'اختصر الخبر لقراءة متصلة ضمن المدة المطلوبة. أبقِ الإسناد والأرقام.' },
  '/عناوين': { mode: 'HEADLINES', label: 'العنوان', instruction: 'اقترح ثلاثة عناوين مختلفة، كل عنوان في سطر واحد.' },
  '/عاجل': { mode: 'LOWER_THIRDS', label: 'العاجل في العنوان المختصر', instruction: 'ضع في breakingTicker سطرًا عاجلًا من 90 حرفًا على الأكثر.' },
  '/كايران': { mode: 'LOWER_THIRDS', label: 'الكايران', instruction: 'ضع في topicStraps عناوين جرافيك قصيرة لا يتجاوز كل منها 55 حرفًا.' },
  '/ملخص': { mode: 'BROADCAST_FORMAT', label: 'المقدمة والملخص', instruction: 'لخّص الخبر في سطرين فقط. ضع الأول في anchorIntro والثاني في عنصر واحد من voiceOver.' },
  '/أسئلة-ضيف': { mode: 'QUESTIONS', label: 'نص سؤال الضيف', instruction: '' },
  '/كلمات-مفتاحية': { mode: 'TV_REWRITE', label: 'الكلمات المفتاحية', instruction: 'خصّص حقل summary لكلمات الأرشفة فقط. استخرج من المادة حتى ثماني كلمات أو عبارات قصيرة تفصلها فواصل عربية.' },
} as const;

export type FieldCommand = keyof typeof fieldCommands;
export type FieldContext = 'news' | 'story' | 'question';
export type FieldOutput =
  | { type: 'HEADLINES'; headlines: { title: string }[] }
  | { type: 'BROADCAST_FORMAT'; anchorIntro: string; voiceOver: string[] }
  | { type: 'LOWER_THIRDS'; breakingTicker: string; topicStraps: { headline: string }[] }
  | { type: 'ANCHOR_LEAD'; lead1: string; lead2: string }
  | { type: 'TV_REWRITE'; summary: string }
  | { type: 'QUESTIONS'; suggestions: { title: string }[] };

export function commandsFor(context: FieldContext, hasStrap: boolean) {
  return (Object.keys(fieldCommands) as FieldCommand[]).filter(command => {
    if (context === 'question' || command === '/أسئلة-ضيف') return context === 'question' && command === '/أسئلة-ضيف';
    if (command === '/كايران') return hasStrap;
    if (command === '/عاجل' || command === '/كلمات-مفتاحية') return context === 'news';
    return true;
  });
}

export function fieldRequest(command: FieldCommand, provider: AiProviderId | '', localOnly: boolean,
  source: { title: string; summary?: string; content: string }, seconds: number) {
  if (command === '/اختصار-للهواء' && (!Number.isInteger(seconds) || seconds < 10 || seconds > 300)) return null;
  const { mode, instruction } = fieldCommands[command];
  return buildCopilotRequest({ ...source, mode, provider, localOnly, instruction,
    ...(mode === 'BROADCAST_FORMAT' && { formatCode: 'VO', targetSeconds: command === '/ملخص' ? 15 : seconds }) });
}

export function fieldSuggestions(command: FieldCommand, response: FieldOutput) {
  if (response.type !== fieldCommands[command].mode) return [];
  let options: string[];
  switch (response.type) {
    case 'HEADLINES': options = response.headlines.map(item => item.title); break;
    case 'BROADCAST_FORMAT': options = [[response.anchorIntro, ...response.voiceOver].filter(Boolean).join('\n')]; break;
    case 'LOWER_THIRDS': options = command === '/عاجل' ? [response.breakingTicker] : response.topicStraps.map(item => item.headline); break;
    case 'ANCHOR_LEAD': options = [response.lead1, response.lead2]; break;
    case 'TV_REWRITE': options = [response.summary]; break;
    case 'QUESTIONS': options = response.suggestions.map(item => item.title); break;
  }
  return [...new Set(options.map(item => item.trim()).filter(Boolean))];
}

export function fieldKeywords(text: string) {
  return [...new Set(text.split(/[,،;؛\n]/u).map(item => item.trim()).filter(Boolean))];
}

export function inspectFieldText(command: FieldCommand, text: string, wpm?: number) {
  const value = text.trim();
  const words = countWords(value);
  const characters = Array.from(value).length;
  const seconds = readingSeconds(words, wpm);
  const limit = command === '/عاجل' ? 90 : command === '/كايران' ? 55 : command === '/عناوين' ? 200 : undefined;
  let error = '';
  if (!value || (command === '/كلمات-مفتاحية' && !fieldKeywords(value).length)) error = 'أضف نصًا أولًا.';
  else if (limit && (characters > limit || /[\r\n]/u.test(value))) error = 'اكتب سطرًا واحدًا بحد أقصى ' + limit + ' حرفًا.';
  else if (command === '/كايران' && /[\[\]|]/u.test(value)) error = 'احذف فواصل وسوم الجرافيك من نص الشارة.';
  else if (command === '/ملخص' && value.split(/\r?\n/u).filter(line => line.trim()).length !== 2) error = 'قسّم الملخص إلى سطرين.';
  else if (command === '/كلمات-مفتاحية' && fieldKeywords(value).length > 8) error = 'اختر ثماني كلمات مفتاحية على الأكثر.';
  return { value, words, characters, seconds, error };
}

export function fieldParagraphs(value: string) {
  return value.split(/\r?\n/u).map(line => '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join('');
}
