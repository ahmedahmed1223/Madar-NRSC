// Slash shortcuts only fill the composer with an editable prompt; nothing is sent automatically.
export const slashCommands = [
  ['/تدقيق', 'دقّق النص الآتي لغويًا وإملائيًا دون تغيير المعنى أو إضافة معلومات، واذكر كل تعديل:\n'],
  ['/صياغة', 'أعد صياغة النص الآتي بأسلوب نشرة تلفزيونية قصيرة وواضحة مع إبقاء الأسماء والأرقام كما هي:\n'],
  ['/عناوين', 'اقترح ثلاثة عناوين دقيقة ومحايدة للنص الآتي دون إضافة معلومات:\n'],
  ['/اختصار', 'اختصر النص الآتي إلى ثلاث نقاط مع الحفاظ على الإسناد والأرقام:\n'],
  ['/تحقق', 'حدّد ما يحتاج إلى تحقق أو مصدر في المادة الآتية قبل تسليمها:\n'],
  ['/تسليم', 'اكتب ملخص تسليم مناوبة موجزًا من المعلومات الآتية، مع المعلّق والمطلوب متابعته:\n'],
] as const;

export function matchSlash(draft: string) {
  if (!/^\/\S*$/.test(draft)) return [];
  return slashCommands.filter(([name]) => name.startsWith(draft));
}

export function SlashCommands({ draft, onPick }: { draft: string; onPick: (text: string) => void }) {
  const matches = matchSlash(draft);
  if (!matches.length) return null;
  return <div className="aiw-prompts aiw-slash" role="group" aria-label="أوامر سريعة">
    {matches.map(([name, text]) => <button type="button" key={name} title={text} onClick={() => onPick(text)}>{name}</button>)}
  </div>;
}
