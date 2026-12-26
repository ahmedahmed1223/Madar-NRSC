import { expect, test } from 'vitest';
import { fitDuration, fromBrief, planFromText, projectSchema, sample, storyboardPlan, timeline } from '../../src/components/autoGraphics/project';

const real = { ...sample, sample: false, title: 'زيارات المركز', source: 'التقرير الرسمي' };

test('a natural Arabic brief creates timed editable chart scenes in instruction order with only supplied facts', () => {
  const plan = fromBrief({ ...sample, prompt: [
    'أنشئ فيديو عمودي عن زيارات المركز لمدة ٢٣ ثانية، اعرض الاتجاه ثم رتّب القيم ثم اختم بنسبة التغيير',
    'الأحد: ١٠', 'الإثنين: ٢٠', 'الثلاثاء: ٣٠', 'المصدر: التقرير الرسمي',
  ].join('\n') });
  expect(plan).toMatchObject({ title: real.title, duration: 23, aspect: '9:16', source: real.source, sample: false });
  expect(plan.shots?.map(s => s.kind)).toEqual(['intro', 'trend', 'rank', 'result']);
  expect(plan.rows.map(r => r.value)).toEqual(['١٠','٢٠','٣٠']);
  expect(timeline(plan).at(-1)?.end).toBe(23);
  expect(projectSchema.safeParse(plan).success).toBe(true);
});

test('brief reads Arabic durations, keeps locally authored scenes and supports deliberate retiming', () => {
  const shots = planFromText('الأولى|الافتتاح\nالثانية|الختام','event');
  for (const [duration, expected] of [['دقيقة ونصف',90],['دقيقة و١٥ ثانية',75],['نصف دقيقة',30],['ثلاثين ثانية',30],['٦ ثوانٍ',6]] as const) {
    const plan = fromBrief({ ...real, shots, prompt: 'اجعل المدة ' + duration });
    expect(plan.duration).toBe(expected);
    expect(plan.shots?.map(s => s.text)).toEqual(['الافتتاح', 'الختام']);
    expect(timeline(plan).at(-1)?.end).toBe(expected);
  }
  expect(() => fromBrief({ ...real, prompt: 'أنشئ فيديو لمدة ٢ دقيقة' })).toThrow();
  expect(() => fromBrief({ ...real, prompt: 'أنشئ فيديو لمدة ٧٫٥ ثانية' })).toThrow();
});

test('stories and structured replies preserve Arabic copy, weights and authored audio metadata', () => {
  const p = { ...real, duration: 19, script: 'نص التعليق المخصص', storyboard: {
    kind: 'event' as const, source: 'مركز الأخبار',
    text: 'افتتاح | الحكاية | كيف بدأت؟ | ٤\nاقتباس | نور | فكرة جديدة | ١٠\nختام | غدًا | نلتقي | ٥',
  } };
  expect(storyboardPlan(p)).toMatchObject({ source: p.storyboard.source, script: p.script, duration: 19,
    shots: [{ kind: 'intro', seconds: 4 }, { kind: 'quote', seconds: 10, text: 'فكرة جديدة' }, { kind: 'end', seconds: 5 }] });
  const plan = fromBrief({ ...sample, prompt: 'فيديو مربع بعنوان «البداية» في ١١ ثانية\nأمس|افتتاح المكتبة\nاقتباس|ليلى|أحب القراءة\nختام|اليوم|زيارة طلاب المدرسة\nالمصدر: بيان المدرسة' });
  expect(plan).toMatchObject({ duration: 11, aspect: '1:1', title: 'البداية', source: 'بيان المدرسة' });
  expect(plan.shots?.map(s => s.kind)).toEqual(['intro', 'event', 'quote', 'end']);
  expect(timeline(plan).at(-1)?.end).toBe(11);
});

test('missing data, sources and unknown scene types never borrow training claims', () => {
  expect(() => fromBrief({ ...sample, prompt: 'اعرض ترتيب الزيارات في ١٥ ثانية' })).toThrow();
  const draft = fromBrief({ ...sample, prompt: 'قارن «العدد» في ٢٠ ثانية\nأ: ١\nب: ٢' });
  expect(draft.source).toBe('');
  expect(projectSchema.safeParse(draft).success).toBe(false);
  expect(() => storyboardPlan({ ...sample, storyboard: { text: 'مقارنة|الأرقام|', kind: 'event', source: 'الخبر' } })).toThrow();
  expect(() => planFromText('مجهول|عنوان|نص', 'event')).toThrow();
  expect(() => planFromText('افتتاح|عنوان|نص|٠', 'event')).toThrow();
  expect(() => fromBrief({ ...real, prompt: 'رتب\nأ: ١\nب: سالب' })).toThrow();
  expect(() => fromBrief({ ...real, prompt: 'قارن\nأ: ١\nب: ٢\nج: غير معروف' })).toThrow();
  expect(() => fromBrief({ ...real, prompt: 'قارن\nالمصدر: ملف أ\nالمصدر: ملف ب' })).toThrow();
});

test('retiming existing work keeps the same audio settings, captions and field data', () => {
  const shots = planFromText('افتتاح|القصة|البداية|٤\nمحطة|الأحد|زيارة|١١','event');
  shots[1].caption = 'ترجمة معتمدة';
  const p = { ...real, shots, prompt:'اجعل المدة ٢٠ ثانية', script:'تعليق', voiceStart: 3, voiceLevel: 81, volume: 15, fade: true };
  const revised = fromBrief(p);
  expect(revised).toMatchObject({ duration:20, voiceStart:3, voiceLevel:81, volume:15, fade:true, script:'تعليق', rows:p.rows });
  expect(revised.shots?.[1].caption).toBe('ترجمة معتمدة');
});

test('integer distribution is exact, stable, and cannot silently discard a shot', () => {
  const shots = planFromText('أ\nعنوان|نص أطول بكثير لوصف مشهد مختلف\nب', 'event');
  const original = structuredClone(shots);
  for (let seconds = 6; seconds <= 90; seconds++) {
    const result = fitDuration(shots, seconds);
    expect(result.reduce((n,s) => n+s.seconds,0)).toBe(seconds);
    expect(result.every(s => s.seconds > 0 && Number.isInteger(s.seconds))).toBe(true);
  }
  expect(shots).toEqual(original);
  expect(() => fitDuration([...shots,...shots,...shots],6)).toThrow();
});
