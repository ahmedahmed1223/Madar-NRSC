import { expect, test } from 'vitest';
import { drawFrame } from '../../src/components/autoGraphics/draw';
import { planFromText, projectSchema, sample, storyboardPlan, timeline, type Project } from '../../src/components/autoGraphics/project';
import { slideStyleFor, slideStyleLabels, slideStyles, splitSlideLines } from '../../src/components/autoGraphics/slideStyle';
import { starterPlan, starters } from '../../src/components/autoGraphics/starters';

const storyboard = { kind:'quote' as const, text:'ليلى|افتتح المركز أبوابه للزوار.', source:'المؤتمر الصحفي' };
const copy = 'بدأت الزيارة في الساعة الثامنة. شارك فيها ١٢ طالبًا، وتعرّفوا إلى المجموعة الجديدة. '.repeat(8).trim();

test('Arabic paragraphs split into consecutive editable scenes, preserving attribution, numbers and total duration', () => {
  const text = 'ليلى | '+copy;
  const p = storyboardPlan({ ...sample, duration:60, storyboard:{...storyboard,text} });
  const scenes = p.shots!.slice(1);
  expect(scenes.length).toBeGreaterThan(3);
  expect(scenes.every(s => s.heading==='ليلى' && s.kind==='quote' && s.text.length<=145)).toBe(true);
  expect(scenes.map(s=>s.text).join(' ')).toBe(copy);
  expect(timeline(p).at(-1)?.end).toBe(60);
  expect(p.slideStyle).toBe('quote');
  expect(planFromText('اقتباس | ليلى | سؤال؟ | ٧','end')).toEqual([{kind:'quote',heading:'ليلى',text:'سؤال؟',seconds:7}]);
  expect(() => splitSlideLines('ك'.repeat(301))).toThrow();
  expect(() => splitSlideLines('قصير\n'.repeat(24))).toThrow();
  expect(() => splitSlideLines('جملة. '.repeat(1001))).toThrow();
});

// Record the actual shared preview/export drawing calls, without browser fonts.
function record(p:Project,time:number) {
  const operations:unknown[] = [];
  const ctx:Record<string,unknown> = {
    globalAlpha:1, measureText:(s:string)=>({width:s.length*20}),
    createRadialGradient:()=>({addColorStop:()=>{}}),
  };
  for (const name of ['save','restore','scale','translate','fillRect','fillText','beginPath','lineTo','arc','stroke','fill']) {
    ctx[name] = (...args:unknown[]) => operations.push([name,...args]);
  }
  drawFrame({width:1280,height:720,getContext:()=>ctx} as unknown as HTMLCanvasElement,p,time);
  return operations;
}

test('all thirteen presets persist and render distinct motion on the same source; still remains static', () => {
  expect(starters.map(s=>s.slideStyle)).toEqual(slideStyles);
  const signatures = new Set<string>();
  for (const preset of starters) {
    const draft = starterPlan({...sample,storyboard,motion:'still'},preset);
    expect(draft.motion).toBe('still');
    expect(draft.slideStyle).toBe(preset.slideStyle);
    expect(preset.label).toBe(slideStyleLabels[preset.slideStyle]);
    expect(projectSchema.parse(draft).slideStyle).toBe(preset.slideStyle);
    const p = {...sample,slideStyle:preset.slideStyle};
    signatures.add(JSON.stringify(record(p,.1)));
    expect(record(p,.1)).not.toEqual(record(p,2));
    expect(record({...p,motion:'gentle'},.1)).not.toEqual(record(p,.1));
    expect(record({...p,motion:'still'},.1)).toEqual(record({...p,motion:'still'},2));
  }
  expect(signatures.size).toBe(13);
  expect(projectSchema.safeParse({...sample,slideStyle:'unknown'}).success).toBe(false);
});

test('statistical infographic uses separate timed intro, chart, trend and result scenes', () => {
  const plan = starterPlan({...sample,motion:'gentle'},starters[0]);
  expect(slideStyleFor(plan)).toBe('infographic');
  expect(plan.motion).toBe('gentle');
  expect(timeline(plan).map(t=>t.shot.kind)).toEqual(['intro','bars','trend','result']);
  for (const {start,end} of timeline(plan)) {
    expect(record(plan,start+.01)).not.toEqual(record(plan,(start+end)/2));
  }
  expect(slideStyleFor({...sample,slideStyle:'vertical'})).toBe('social');
  expect(slideStyleFor({...sample,slideStyle:'bulletin'})).toBe('news');
});
