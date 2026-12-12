type Suggestion = [label: string, text: string];
const suggestions = {
  free: [
    ['رتّب أفكاري', 'ساعدني في ترتيب أفكاري. ابدأ بسؤال واحد عن الهدف.'],
    ['فكّر معي', 'اقترح ثلاثة مسارات مختلفة بعد أن تسألني عن المشكلة والقيود.'],
    ['اشرح ببساطة', 'اشرح لي الموضوع الآتي بلغة بسيطة، مع مثال عملي. '],
  ],
  news: [
    ['قارن المصادر', 'قارن الروايات التالية. انسب كل رقم إلى مصدره وافصل التصحيح اللاحق عن الخبر الأول والشائعات. '],
    ['اقترح عناوين', 'اقترح ثلاثة عناوين دقيقة ومحايدة للنص الآتي دون إضافة معلومات. '],
    ['حدّد ما ينقص', 'حدّد ما يحتاج إلى تحقق أو مصدر في المادة الآتية قبل تسليمها. '],
  ],
  programmes: [
    ['خطّط للحلقة', 'اسألني عن مدة الحلقة وجمهورها، ثم اقترح فقرات متوازنة وتحقّق من مجموع المدد.'],
    ['حضّر الأسئلة', 'اقترح أسئلة مفتوحة للضيف دون افتراض سيرته أو موقفه. سأذكر المحور. '],
    ['اكتب المقدمة', 'اقترح مقدمة قصيرة للمقدّم انطلاقًا من المعلومات التي سأذكرها فقط. '],
  ],
  general: [
    ['ابدأ بفكرة', 'ساعدني في اختيار فكرة قابلة للتنفيذ، واسألني أولًا عن الجمهور والهدف.'],
    ['لخّص نصًا', 'لخّص النص الآتي في ثلاث نقاط، مع إبقاء الأسماء والأرقام كما هي. '],
    ['رتّب عملي', 'اقترح ترتيبًا للأولويات بناء على المواعيد والمهام التي سأذكرها. '],
  ],
  followUp: [
    ['اختصر الرد', 'اختصر الرد السابق مع الحفاظ على الإسناد والمعلومات المؤكدة.'],
    ['ما الذي ينقص؟', 'ما الذي يحتاج إلى تحقق في الرد السابق؟ افصل الوقائع عن الافتراضات.'],
  ],
} satisfies Record<string, Suggestion[]>;

// Only the current screen category and conversation state select these local starters.
export function QuickSuggestions({ area, onChoose, disabled, starter }: {
  area: keyof typeof suggestions; starter?: string; onChoose: (text: string) => void; disabled: boolean;
}) {
  const choices: Suggestion[] = area === 'general' && starter
    ? [['ابدأ من هذه الصفحة', starter], ...suggestions.general.slice(1)] : suggestions[area];
  return <div className="aiw-prompts" role="group" aria-label="اقتراحات للبدء">
    {choices.map(([label, text]) =>
      <button type="button" key={label} disabled={disabled} title={text} onClick={() => onChoose(text)}>{label}</button>)}
  </div>;
}
