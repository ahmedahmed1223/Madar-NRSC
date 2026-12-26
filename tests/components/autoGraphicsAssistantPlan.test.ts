import { describe, expect, it } from 'vitest';
import { sample,timeline } from '../../src/components/autoGraphics/project';
import { applyPlan, issuesFor, parsePlan, sourceConflicts, storyboardPrompt, videoReview, type Brief } from '../../src/components/autoGraphics/storyboardPlan';
const b:Brief={title:'تقرير الزيارة',source:'بيان المكتب',request:'موجز',content:'أعلن المركز تسجيل ٢٤ زيارة.\nتفتح المكتبة في الصباح.',duration:15,style:'news',aspect:'9:16'};
const s={kind:'figure',heading:'الزيارات',text:'24',narration:'سجّل المركز ٢٤ زيارة',evidence:'تسجيل ٢٤ زيارة',seconds:6} as const;
const shots=[s,{...s,kind:'end' as const,text:'تفتح المكتبة في الصباح.',evidence:'تفتح المكتبة في الصباح.',narration:'تفتح المكتبة في الصباح.',seconds:7}];
describe('explicit editorial review',()=>{
  it('blocks ungrounded numbers, quotes, chart data and malformed proposals',()=>{
    for (const patch of [{text:'25'},{text:'24%'},{kind:'quote' as const,text:'مفتوح'},{evidence:'مرجع مفترض ٢٤'},{kind:'rank' as const}]) {
      expect(issuesFor({...s,...patch},b).length).toBeGreaterThan(0);
      expect(()=>applyPlan(sample,b,[{...s,...patch}])).toThrow();
    }
    expect(()=>parsePlan('{"scenes":[]}',b)).toThrow();
    expect(sourceConflicts('غزة: ١٢\nغزة: 17')).toEqual(['غزة']);
  });
  it('keeps the original untouched and applies only the approved selection',()=>{
    const plan=parsePlan(JSON.stringify({scenes:shots}),b);
    const p=applyPlan(sample,b,[plan[0]]);
    expect(p.shots).toHaveLength(1);
    expect(p.script).toBe(s.narration);
    expect(p.source).toBe(b.source);
    expect(sample.shots).toBeUndefined();
    expect(plan[0].seconds+plan[1].seconds).toBe(15);
    expect(videoReview({...p,script:'تقرير '.repeat(80)})).toContain('التعليق أطول من الوقت المقدّر. اختصره أو زد المدة.');
  });
  it('replaces only the current shot without sending media or the entire project',()=>{
    const original=timeline(sample)[1].shot;
    const task={...b,original:{...original,caption:'غير مصرح'}};
    expect(storyboardPrompt(task)).not.toContain('غير مصرح');
    const p=applyPlan(sample,task,parsePlan(JSON.stringify({scenes:[s]}),task),1);
    expect(p.shots?.[1].text).toBe('24');
    expect(p.shots?.[2]).toEqual(timeline(sample)[2].shot);
    expect(p.duration).toBe(sample.duration);
    expect(p.script).toBe(sample.script);
  });
});
