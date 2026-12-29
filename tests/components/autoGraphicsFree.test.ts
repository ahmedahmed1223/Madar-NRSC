import {expect,it} from 'vitest';
import {freeProject, type FreeBrief} from '../../src/components/autoGraphics/freeProject';
import {projectSchema, sample} from '../../src/components/autoGraphics/project';

const brief:FreeBrief={text:'افتُتحت المكتبة\nبدأت الجولة',title:'',source:'مراسلنا',duration:11,aspect:'9:16',photos:[]};
const photo={credit:'المراسل',jpeg:'/9j/AAAA'};

it('uses only the explicit free brief, in order, and never treats punctuation as chart instructions',()=>{
  const text='عاجل | افتُتحت المكتبة\nالمرجع: ٢٣\nبدأت الجولة';
  const p=freeProject({...brief,text});
  expect(p.shots?.map(s=>s.heading)).toEqual(text.split('\n'));
  expect(p.shots?.reduce((n,s)=>s.seconds+n,0)).toBe(11);
  expect(p.tablePending).toBe(true);
  expect(p.sample).toBe(false);
  expect(p.aspect).toBe('9:16');
  expect(p.storyboard?.text).toBe(text);
  expect(JSON.stringify(p)).not.toContain(sample.source);
  expect(JSON.stringify(p)).not.toContain(sample.rows[0].name);
  expect(projectSchema.safeParse(p).success).toBe(true);
});
it('animates just the supplied pictures, credits each and never drops excess pictures',()=>{
  const p=freeProject({...brief,text:'',photos:[photo,{...photo,credit:'التصوير'}]});
  expect(p.shots?.map(s=>s.photo?.image.credit)).toEqual(['المراسل','التصوير']);
  expect(p.shots?.map(s=>s.photo?.motion)).toEqual(['in','out']);
  expect(p.shots?.map(s=>s.kind)).toEqual(['photo','photo']);
  expect(p.shots?.map(s=>s.seconds)).toEqual([6,5]);
  expect(p.storyboard).toBeUndefined();
  expect(projectSchema.safeParse(p).success).toBe(true);
});
it('requires attribution for pictures, rejects oversize drafts and retains all text for later editing',()=>{
  expect(()=>freeProject({...brief,text:''})).toThrow();
  expect(()=>freeProject({...brief,photos:[{...photo,credit:''}]})).toThrow();
  expect(()=>freeProject({...brief,text:'أ\n'.repeat(7),duration:6})).toThrow();
  expect(()=>freeProject({...brief,photos:Array(9).fill(photo)})).toThrow();
  const copy='مرجع تجريبي. '.repeat(48).trim();
  const p=freeProject({...brief,title:'عنوان',text:copy,photos:[photo]});
  expect(p.shots?.map(s=>s.text).join(' ')).toBe(copy);
  expect(p.shots?.[0].photo?.image).toEqual(photo);
});
