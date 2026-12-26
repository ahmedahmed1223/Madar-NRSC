import { expect, it, vi } from 'vitest';
import { pastedTable } from '../../src/components/autoGraphics/DataPanel';
import { photoWindow, type Photo } from '../../src/components/autoGraphics/photo';
import { sample, projectSchema, planFromText, type Project } from '../../src/components/autoGraphics/project';
import { readProject, audioProject } from '../../src/components/autoGraphics/projectFile';

const photo:Photo = {image:{jpeg:'/9j/AAAA',credit:'أرشيف'},x:.3,y:.4,motion:'in',position:'bottom'};
const project:Project = {...sample,shots:[{kind:'photo',heading:'عنوان',text:'نص',seconds:15,photo}]};

it('parses pasted rows and refuses unsupported or malformed data',()=>{
  expect(pastedTable('الفترة\tالقيمة\nأ\t١٢\nب\t٣٤')).toEqual([{name:'أ',value:'١٢'},{name:'ب',value:'٣٤'}]);
  expect(()=>pastedTable('أ\t١\t٢\nب\t٣')).toThrow();
  expect(()=>pastedTable('أ\t١\nب\tنص')).toThrow();
});

it('keeps zoom and pan inside the image for every supported orientation and focus',()=>{
  for (const aspect of [16/9,9/16,4/5,1]) for (const x of [0,.5,1]) for (const motion of ['in','out','left','right','still'] as const) {
    const p={...photo,x,y:1-x,motion};
    const crop=(t:number,still=false)=>photoWindow(p,1280,720,aspect,t,still);
    for (const t of [0,.3,1]) {
      const r=crop(t);
      expect(r.x).toBeGreaterThanOrEqual(0); expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x+r.width).toBeLessThanOrEqual(1280.001); expect(r.y+r.height).toBeLessThanOrEqual(720.001);
      expect(r.width/r.height).toBeCloseTo(aspect);
    }
    expect(crop(1,true)).toEqual(crop(0,true));
    if (motion==='in') expect(crop(1).width).toBeLessThan(crop(0).width);
    if (motion==='out') expect(crop(1).width).toBeGreaterThan(crop(0).width);
    if (motion==='left') expect(crop(1).x).toBeLessThan(crop(0).x);
    if (motion==='right') expect(crop(1).x).toBeGreaterThan(crop(0).x);
  }
});

it('rejects hidden, remote, malformed and missing photos and preserves the original metadata limit', async()=>{
  const s=project.shots![0];
  for (const patch of [{kind:'intro'},{photo:undefined},{photo:{...photo,x:-.01}},
    {photo:{...photo,image:{credit:'أ',jpeg:'https://invalid.test/p.jpg'}}},{photo:{...photo,image:{...photo.image,credit:' '}}}]) {
    expect(projectSchema.safeParse({...sample,shots:[{...s,...patch}]}).success).toBe(false);
  }
  expect(()=>planFromText('photo | خبر | نص','event')).toThrow();
  await expect(readProject(new Blob([JSON.stringify(project)]))).rejects.toThrow();
  await expect(readProject(new Blob([JSON.stringify(sample),' '.repeat(196608)]))).rejects.toThrow('ملف كبير');
});

it('restores the exact embedded photo and audio with an expanded image-only allowance',async()=>{
  const jpeg=btoa(String.fromCharCode(255,216,255,192,0,17,8,0,24,0,32,0,0,0)+'a'.repeat(160000));
  const p={...project,shots:[{...project.shots![0],photo:{...photo,image:{...photo.image,jpeg}}}]};
  const file = new File(['voice'],'voice.wav',{type:'audio/wav'});
  const track = {file,name:file.name,buffer:{} as AudioBuffer};
  const blob = audioProject(p,{voice:track});
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async()=>({width:32,height:24,close}));
  vi.stubGlobal('document',{createElement:()=>({getContext:()=>({fillRect:vi.fn(),drawImage:vi.fn()})})});
  try {
    const restored = await readProject(blob,async file=>({...track,file}));
    expect(restored.project).toEqual(p);
    expect(await restored.tracks.voice?.file.text()).toBe('voice');
    expect(close).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});
