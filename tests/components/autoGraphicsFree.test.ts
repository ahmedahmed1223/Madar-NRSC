import {expect,it} from 'vitest';
import {freeProject, type FreeBrief} from '../../src/components/autoGraphics/freeProject';
import {projectSchema, sample, sizes, timeline, type Project} from '../../src/components/autoGraphics/project';
import {drawFrame} from '../../src/components/autoGraphics/draw';

const brief:FreeBrief={text:'افتُتحت المكتبة\nبدأت الجولة',title:'',source:'مراسلنا',duration:11,aspect:'9:16',photos:[]};
const photo={credit:'المراسل',jpeg:'/9j/AAAA'};

it('uses only the explicit free brief, in order, and never treats punctuation as chart instructions',()=>{
  const text='عاجل | افتُتحت المكتبة\nالمرجع: ٢٣\nبدأت الجولة';
  const p=freeProject({...brief,text});
  expect(p.shots?.map(s=>s.heading)).toEqual(text.split('\n'));
  expect(p.shots?.map(s=>s.kind)).toEqual(['text','text','text']);
  expect(p.shots?.reduce((n,s)=>s.seconds+n,0)).toBe(11);
  expect(p.tablePending).toBe(true);
  expect(p.sample).toBe(false);
  expect(p.aspect).toBe('9:16');
  expect(p.storyboard?.text).toBe(text);
  expect(JSON.stringify(p)).not.toContain(sample.source);
  expect(JSON.stringify(p)).not.toContain(sample.rows[0].name);
  expect(projectSchema.safeParse(p).success).toBe(true);
});

// Capture the common draw path used for the draft preview, PNGs and video frames.
function record(project:Project, time:number) {
  const [width,height]=sizes[project.aspect!];
  const labels:{line:string;x:number;y:number;size:number;color:string}[]=[];
  const ops:[string,...unknown[]][]=[];
  const ctx={
    globalAlpha:1, font:'',fillStyle:'',
    createRadialGradient:()=>({addColorStop:()=>{}}),
    measureText(line:string){return {width:line.length*parseFloat(this.font.split(' ')[1])*.51};},
    fillText(line:string,x:number,y:number){
      labels.push({line,x,y,size:parseFloat(this.font.split(' ')[1]),color:this.fillStyle});
    },
  };
  for(const name of ['save','restore','translate','scale','fillRect','clearRect']){
    Object.assign(ctx,{[name]:(...args:unknown[])=>ops.push([name,...args])});
  }
  drawFrame({width,height,getContext:()=>ctx} as unknown as HTMLCanvasElement,project,time);
  return {ops,labels};
}

it('varies the actual typography and motion for equal free scenes, while still mode is time-independent',()=>{
  const p=freeProject({...brief,text:'افتتاح المكتبة\n'.repeat(4)});
  const type=new Set<string>(),motion=new Set<string>();
  const still={...p,motion:'still' as const};
  for(const {start} of timeline(p)){
    const {labels}=record(still,start+.1);
    expect(labels.some(l=>l.line==='ختام')).toBe(false);
    type.add(JSON.stringify(labels.filter(l=>l.line.includes('افتتاح'))));
    motion.add(JSON.stringify(record(p,start+.1).ops.filter(([name])=>name==='translate'||name==='scale')));
    expect(record(still,start+.1)).toEqual(record(still,start+.8));
    expect(record(p,start+.1)).not.toEqual(record(p,start+.8));
  }
  expect(type.size).toBe(4);
  expect(motion.size).toBeGreaterThanOrEqual(3);
});

it('keeps a leading number exactly as supplied and separates it from its description without inventing data',()=>{
  const p=freeProject({...brief,text:'٢٥٫٧٪ نسبة الزيادة'});
  const {labels}=record(p,2);
  expect(labels.find(l=>l.line==='٢٥٫٧٪')!.size).toBeGreaterThan(labels.find(l=>l.line.includes('نسبة'))!.size);
  expect(labels.filter(l=>l.line.includes('٢٥'))).toHaveLength(1);
});

it('keeps multi-line Arabic copy and its source within the picture across all four ratios',()=>{
  const text='هذه تجربة لاختبار العناوين على شاشات متعددة من دون قص النص أو عرضه في سطر طويل يصعب على المشاهد قراءته.';
  for(const aspect of Object.keys(sizes) as FreeBrief['aspect'][]){
    const p=freeProject({...brief,aspect,text,title:'تجربة'});
    const labels=record(p,2).labels;
    const [w,h]=sizes[aspect];
    const copy=labels.filter(l=>l.color==='#fff');
    expect(copy.length).toBeGreaterThan(1);
    expect(copy.map(l=>l.line).join(' ')).toBe(text);
    expect(copy.every(l=>l.y>1280*h/w*.15&&l.y<1280*h/w*.83)).toBe(true);
    expect(labels.some(l=>l.line.includes(brief.source))).toBe(true);
  }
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
