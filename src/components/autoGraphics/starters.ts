import { fitDuration, planFromText, sample, timeline, type Project, type Shot } from './project';

type Starter = {
  label:string; aspect: NonNullable<Project['aspect']>; style: Project['style'];
  charts?: Shot['kind'][]; kind?: 'event'|'quote'|'end'; tip:string;
};
export const starters: Starter[] = [
  { label:'إنفوجرافيك إحصائي', aspect:'16:9', style:'sea', charts:['bars','trend','result'], tip:'استخدم قيمًا مرتّبة زمنيًا للمقارنة والاتجاه والنتيجة.' },
  { label:'مقارنة فترتين', aspect:'16:9', style:'blue', charts:['bars','result'], tip:'أدخل صفّين بالترتيب من الفترة الأولى إلى الثانية.' },
  { label:'تصنيف وترتيب', aspect:'4:5', style:'plum', charts:['rank'], tip:'تُرتّب القيم تنازليًا مع تمييز أعلى قيمة.' },
  { label:'شرح بيانات وتقرير', aspect:'16:9', style:'blue', charts:['trend','result'], tip:'رتّب القياسات بالتاريخ لعرض منحنى التغيّر.' },
  { label:'خبر قصير', aspect:'16:9', style:'blue', kind:'end', tip:'ابدأ بأهم معلومة ثم أضف سياق الخبر.' },
  { label:'تسلسل زمني', aspect:'16:9', style:'sea', kind:'event', tip:'اكتب كل تاريخ ثم علامة | ثم وصف الحدث.' },
  { label:'اقتباسات وتصريحات', aspect:'1:1', style:'plum', kind:'quote', tip:'اكتب اسم المتحدث ثم علامة | ثم كلامه حرفيًا.' },
  { label:'بطاقات معلومات', aspect:'4:5', style:'sea', kind:'end', tip:'ضع فكرة واحدة في كل سطر.' },
  { label:'ملخّص نشرة', aspect:'16:9', style:'blue', kind:'end', tip:'أدخل عناوين النشرة وموجز كل خبر في سطر مستقل.' },
  { label:'مقدّمة برنامج', aspect:'16:9', style:'plum', kind:'end', tip:'استخدم عنوان الحلقة ثم سطرًا لكل محور.' },
  { label:'فيديو توعوي', aspect:'4:5', style:'sea', kind:'end', tip:'اكتب الخطوات بالترتيب ثم اختم بتوجيه عملي.' },
  { label:'منشور اجتماعي', aspect:'1:1', style:'blue', kind:'end', tip:'اكتب جملًا قصيرة مع عنوان واضح.' },
  { label:'فيديو عمودي قصير', aspect:'9:16', style:'plum', kind:'end', tip:'حدّد رسالة واحدة لكل مشهد واقرأها على شاشة الهاتف.' },
];

export function starterPlan(p: Project, preset: Starter): Project {
  let parts: Shot[];
  const text = p.storyboard?.text.trim() ?? '';
  if (preset.charts) {
    if (preset.charts.length === 2 && preset.charts[0] === 'bars' && p.rows.length !== 2) throw Error('اختر فترتين فقط في جدول البيانات.');
    parts = preset.charts.map(kind => ({kind,heading:'',text:kind === 'result' ? p.outro : '',seconds:kind === 'result' ? 4 : 7}));
  } else {
    parts = planFromText(text,preset.kind ?? 'end');
    if (parts.some(s => ['bars','rank','trend','result'].includes(s.kind))) throw Error('اختر قالب بيانات لعرض الأرقام.');
  }
  if (parts[0].kind !== 'intro') parts.unshift({kind:'intro',heading:'',text:preset.charts ? p.intro : '',seconds:4});
  const title = !preset.charts && p.title === sample.title ?
    (parts.find(s => s.heading && !s.heading.startsWith('المحطة '))?.heading ?? '').slice(0,72) : p.title;
  return { ...p, title, shots:fitDuration(parts,p.duration), aspect:preset.aspect, style:preset.style, motion:'gentle',
    source:preset.charts ? p.source : p.storyboard?.source || '' };
}

// Alternatives are derived from existing material. Replacing one shot never shifts its neighbours.
export function alternatives(p: Project, selected: Shot) {
  const choices: {label:string; shot:Shot}[] = [];
  if (timeline(p).some(({shot}) => ['bars','rank','trend','result'].includes(shot.kind))) {
    for (const row of p.rows) {
      if (!row.name.trim() || !row.value.trim()) continue;
      choices.push({label:row.name + ' · ' + row.value,shot:{kind:'figure',heading:row.name,text:row.value,seconds:selected.seconds}});
    }
  }
  const draft = p.storyboard;
  if (draft && draft.source.trim() === p.source.trim()) {
    try {
      for (const shot of planFromText(draft.text,draft.kind)) {
        if (['bars','rank','trend','result'].includes(shot.kind)) continue;
        choices.push({label:[shot.heading,shot.text].filter(Boolean).join(' · '), shot:{...shot,seconds:selected.seconds}});
      }
    } catch { /* An unfinished script remains editable in the storyboard. */ }
  }
  return choices;
}
