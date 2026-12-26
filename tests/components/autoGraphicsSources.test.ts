import { expect,it } from 'vitest';
import type { MediaFile, NewsItem } from '../../src/types';
import type { Bulletin, BulletinStory } from '../../src/shared/bulletins';
import { audioPath, eligibleArticle, eligibleStory, sourceCopy } from '../../src/components/autoGraphics/sourcePolicy';
import { alternatives, starterPlan, starters } from '../../src/components/autoGraphics/starters';
import { fromBrief, projectSchema, sample, timeline } from '../../src/components/autoGraphics/project';
import { audioProject, readProject } from '../../src/components/autoGraphics/projectFile';
import { voiceDuration } from '../../src/components/autoGraphics/transport';

it('retains map references for drawing and rejects remote or broken images, missing credits and out-of-range pins', async () => {
  const map = {jpeg:'/9j/AAAA',credit:'أرشيف'};
  const point = {x:.35,y:.6,label:'موقع المكتبة'};
  const shot = {kind:'map',text:'',heading:'',seconds:sample.duration,markers:[point]};
  const data = {...sample,map,shots:[shot]};
  expect(projectSchema.parse(data).map).toBe(map);
  for (const extra of [{map:undefined},{map:{...map,jpeg:'https://invalid.example/map'}},{map:{...map,credit:' '}},
    {shots:[{...shot,markers:[{...point,y:1.5}]}]},{shots:[{...shot,markers:Array(9).fill(point)}]}]) {
    expect(projectSchema.safeParse({...data,...extra}).success).toBe(false);
  }
  await expect(readProject(new Blob([JSON.stringify(data)]))).rejects.toThrow();
});

it('accepts only approved current-station copy without a private or embargoed origin', () => {
  const item = {id:'a',stationId:'s',title:'مادة',summary:'مضمون',status:'APPROVED'} as NewsItem;
  expect(eligibleArticle(item,'s')).toBe(true);
  for (const extra of [{stationId:'elsewhere'},{messageOrigin:{}},{status:'DRAFT'},{deletedAt:'today'},
    {embargoUntil:'invalid'},{embargoUntil:'2099-01-01T00:00:00Z'}]) {
    expect(eligibleArticle({...item,...extra} as NewsItem,'s')).toBe(false);
  }
  const b = {id:'b',stationId:'s',approvalSteps:[{id:'final',kind:'CHIEF'}]} as Bulletin;
  const story = {bulletinId:'b',newsId:'a',approvedAt:'2025-01-01',approvedById:'u',status:'APPROVED',script:'نص',approvals:[{stepId:'final'}]} as BulletinStory;
  expect(eligibleStory({...story,approvals:[]},b,'s',item)).toBe(false);
  expect(eligibleStory(story,b,'s',item)).toBe(true);
  expect(eligibleStory(story,b,'s')).toBe(false);
  expect(eligibleStory(story,{...b,ownerStationId:'x'},'s',item)).toBe(false);
  expect(eligibleStory({...story,killed:true},b,'s',item)).toBe(false);
  expect(eligibleStory({...story,floated:true},b,'s',item)).toBe(false);
  expect(sourceCopy('<script>bad()</script><b>أهلا.</b> هنا|القدس')).toBe('أهلا.\nهنا،القدس');
});

it('filters audio before download and rejects expired or one-use rights and remote files', () => {
  const row = {mediaType:'AUDIO',fileUrl:'/api/v1/media/files/upload_id',rights:{status:'CLEARED'}} as MediaFile;
  expect(audioPath(row)).toBe(row.fileUrl);
  for (const extra of [{deletedAt:'x'},{mediaType:'VIDEO'},{privateMessageMedia:{}},{rights:null},
    {rights:{status:'CLEARED',origin:'ONE_TIME'}},{rights:{status:'CLEARED',expiresAt:'2000-01-01T00:00:00Z'}},
    {rights:{status:'RESTRICTED'}},{fileSize:16_000_001},{fileUrl:'https://untrusted.invalid/song'},
    {fileUrl:'/api/v1/media/files/../private'}]) {
    expect(audioPath({...row,...extra} as MediaFile)).toBeUndefined();
  }
  expect(audioPath({...row,rights:{status:'CLEARED',expiresAt:'2026-06-01T00:00:00Z'}},
    new Date('2026-05-31T23:59:59Z'), new Date('2026-06-01T00:00:01Z'))).toBeUndefined();
  const track = { file:new File(['a'],'a.wav'),name:'a.wav',buffer:{duration:10} as AudioBuffer,
    library:{scope:'x',id:'a',version:2} };
  expect(() => audioProject(sample,{music:track})).toThrow();
  expect(voiceDuration({...sample,voiceSpeed:1.25},track)).toBe(8);
});

it('creates editable project presets and one-scene alternatives without touching neighbours', () => {
  const p = {...sample,storyboard:{kind:'event' as const,text:'الافتتاح|وصف أول\nالمشهد|وصف ثان',source:'الخبر'}};
  for (const option of starters) {
    const draft = starterPlan(p,option);
    expect(projectSchema.safeParse(draft).success).toBe(true);
    expect(timeline(draft).at(-1)?.end).toBe(p.duration);
    if (!option.charts) expect(draft.source).toBe('الخبر');
    const first = draft.shots![0];
    const choices = alternatives(draft,first);
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.every(c => c.shot.seconds === first.seconds)).toBe(true);
  }
  expect(fromBrief({...sample,prompt:'أنشئ فيديو مدته 45 ثانية يشرح تطور الزوار، بحركة هادئة\nأ: ٥\nب: ٨\nالمصدر: السجل'}))
    .toMatchObject({duration:45,motion:'gentle',title:'تطور الزوار',source:'السجل'});
});
