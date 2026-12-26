import {expect,it} from 'vitest';
import Zip from 'jszip';
import {readSourceFile} from '../../src/components/autoGraphics/fileSources';
import {sample,projectSchema,readTable} from '../../src/components/autoGraphics/project';
import {pronounce,arabicVoices} from '../../src/components/autoGraphics/pronunciation';
import {coordinate,mapBounds,mapPoint} from '../../src/components/autoGraphics/mapCoordinates';
import {alphaMovie} from '../../src/components/autoGraphics/alphaMovie';
import {deliveryArchive} from '../../src/components/autoGraphics/deliveryArchive';

const read = (text:string,name:string) => readSourceFile(new File([text],name),new AbortController().signal);

it('copies subtitle words, preserves line order and excludes cue timing, markup and instructions',async () => {
  const text = '1\r\n00:00:00,000 --> 00:00:01,500\r\n<b>اليوم</b>\r\n\r\n2\r\n00:00:01,500 --> 00:00:04,000\r\nأ | ب';
  expect((await read(text,'clip.srt'))[0].copy).toBe('اليوم\nأ ، ب');
  const vtt = 'WEBVTT\n\nNOTE ignore me\n\ncue-id\n00:01.000 --> 00:03.000 line:0\nالقدس\nالآن';
  expect((await read(vtt,'clip.vtt'))[0].copy).toBe('القدس الآن');
  await expect(read('No timestamps','clip.vtt')).rejects.toThrow();
  await expect(read('<!DOCTYPE rss SYSTEM "https://invalid.example/"><rss/>','feed.xml')).rejects.toThrow(/كيانات/);
  await expect(read('a'.repeat(1_000_001),'file.txt')).rejects.toThrow(/ميغابايت/);
  await expect(read('a'.repeat(5_000_001),'file.pdf')).rejects.toThrow(/PDF/);
});

it('groups local segments into editable plans and validates numeric API snapshots',async () => {
  const segments = Array.from({length:14},(_,i) => ({text:'خبر '+i}));
  const parts = await read(JSON.stringify({transcript:{segments}}),'segments.json');
  expect(parts).toHaveLength(2);
  expect(parts[0].copy.split('\n')).toHaveLength(12);
  expect(parts[1].copy).toBe('خبر 12\nخبر 13');
  const table = (data:unknown) => readTable(new File([JSON.stringify({data})],'response.json'));
  expect(await table([{name:'أ',value:0},{label:'ب',count:'١٢'}])).toEqual([{name:'أ',value:'0'},{name:'ب',value:'١٢'}]);
  await expect(table([{name:'أ',value:'=12'},{label:'ب',count:4}])).rejects.toThrow();
  await expect(table([{name:'أ',value:[]},{name:'ب',count:5}])).rejects.toThrow();
});

it('uses the longest complete phrase with literal pronunciations and excludes online voices',() => {
  const dictionary = 'مدار = مَدَار\nمدار اليوم = نشرة\nنشرة = خبر\nA+B = $&';
  expect(pronounce('مدار اليوم، ومدار مدار A+B',dictionary)).toBe('نشرة، ومدار مَدَار $&');
  expect(() => pronounce('مدار','مدار = كلمة\nمدار = تكرار')).toThrow();
  expect(projectSchema.parse({...sample,dictionary}).dictionary).toBe(dictionary);
  const voices = [{lang:'ar-SA',localService:true},{lang:'ar',localService:false},{lang:'en',localService:true}];
  expect(arabicVoices(voices as SpeechSynthesisVoice[])).toEqual([voices[0]]);
});

it('uses supplied geographic extents and rejects invalid projections, unknown values and off-map coordinates',() => {
  const bounds = {projection:'flat' as const,north:60,south:0,east:30,west:10};
  expect(coordinate('−١٢٫٩')).toBe(-12.9);
  expect(mapPoint(bounds,15,20)).toEqual({x:.5,y:.75});
  expect(mapPoint({...bounds,projection:'mercator'},30,20)?.y).toBeCloseTo(.5829,3);
  expect(mapPoint(bounds,coordinate(''),10)).toBeUndefined();
  expect(mapPoint(bounds,25,31)).toBeUndefined();
  expect(mapBounds.safeParse({...bounds,projection:'mercator',north:90}).success).toBe(false);
  expect(mapBounds.safeParse({...bounds,west:35}).success).toBe(false);
});

it('writes contiguous QuickTime PNG frames with matching sample offsets and lengths',async () => {
  const movie = alphaMovie(10,10,[new Blob(['abcd'],{type:'image/png'}),new Blob(['123'],{type:'image/png'})]);
  const bytes = await movie.arrayBuffer();
  const view = new DataView(bytes);
  const text = Buffer.from(bytes).toString('latin1');
  expect(movie.type).toBe('video/quicktime');
  const first = text.indexOf('mdat')+4;
  expect(text.slice(first,first+7)).toBe('abcd123');
  expect(view.getUint32(text.indexOf('stco')+12)).toBe(first);
  const size = text.indexOf('stsz');
  expect([12,16,20].map(offset => view.getUint32(size+offset))).toEqual([2,4,3]);
  expect(view.getUint32(text.indexOf('mvhd')+16)).toBe(25);
  expect(() => alphaMovie(10,10,[])).toThrow();
  expect(() => alphaMovie(10,10,[new Blob(['jpg'])])).toThrow();
});

it('packages only delivery content, never drafts or raw audio, and rechecks permission',async () => {
  const file = new File(['visual'],'private-title.mp4',{type:'video/mp4'});
  const project = {...sample,prompt:'private',script:'private',dictionary:'private',audioCredit:'المؤسسة'};
  const blob = await deliveryArchive(file,project,() => true);
  const zip = await Zip.loadAsync(await blob.arrayBuffer());
  expect(Object.keys(zip.files).sort()).toEqual(['metadata.json','subtitles.srt','video.mp4']);
  const notes = await zip.file('metadata.json')!.async('text');
  expect(notes).not.toContain('private');
  expect(JSON.parse(notes).audioCredit).toBe('المؤسسة');
  let count = 0;
  await expect(deliveryArchive(file,project,() => ++count === 1)).rejects.toThrow();
});
