import { expect,it } from 'vitest';
import { instrumental,bedName,type BedSettings } from '../../src/components/autoGraphics/instrumental';
import { audioProject,readProject } from '../../src/components/autoGraphics/projectFile';
import {sample} from '../../src/components/autoGraphics/project';

const settings:BedSettings = {texture:'report',bpm:120,variation:23};
it('synthesizes a repeatable stereo loop and preserves the original PCM in a saved local project',async () => {
  const audio = instrumental(settings);
  const bytes = Buffer.from(audio);
  expect(bytes.toString('ascii',0,4)).toBe('RIFF');
  expect(bytes.toString('ascii',8,12)).toBe('WAVE');
  expect(bytes.readUInt16LE(22)).toBe(2);
  expect(bytes.readUInt32LE(24)).toBe(32000);
  expect(bytes.readUInt32LE(40)).toBe(8*32000*4);
  expect(bytes.equals(Buffer.from(instrumental(settings)))).toBe(true);
  expect(bytes.equals(Buffer.from(instrumental({...settings,variation:24})))).toBe(false);
  expect(bytes.equals(Buffer.from(instrumental({...settings,texture:'soft'})))).toBe(false);
  let peak = 0;
  for (const v of new Int16Array(audio,44)) peak = Math.max(peak,Math.abs(v));
  expect(peak).toBe(25000);
  const file = new File([audio],bedName(settings),{type:'audio/wav'});
  const track = {file,name:file.name,buffer:{duration:8} as AudioBuffer};
  const restored = await readProject(audioProject(sample,{music:track}),async file => ({...track,file}));
  expect(bytes.equals(Buffer.from(await restored.tracks.music!.file.arrayBuffer()))).toBe(true);
});
it('rejects invalid settings and limits generated audio size',()=>{
  for (const patch of [{bpm:71},{bpm:139},{bpm:NaN},{variation:0},{variation:10000},{variation:1.5}]) {
    expect(() => instrumental({...settings,...patch})).toThrow();
  }
  expect(instrumental({...settings,bpm:72,texture:'feature'}).byteLength).toBeLessThan(2_000_000);
});
