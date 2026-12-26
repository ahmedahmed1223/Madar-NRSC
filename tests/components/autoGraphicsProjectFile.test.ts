import { expect, it, vi } from 'vitest';
import { sample } from '../../src/components/autoGraphics/project';
import { audioProject, readProject } from '../../src/components/autoGraphics/projectFile';

const track = (file: File) => ({ name: file.name, file, buffer: {} as AudioBuffer });
const decode = async (file: File) => track(file);

it('keeps original audio bytes and timing separate from legacy JSON projects', async () => {
  const legacy = await readProject(new Blob([JSON.stringify(sample)]), decode);
  expect(legacy).toEqual({ project: sample, tracks: {} });
  const bundle = audioProject({ ...sample, voiceStart: 5 }, {
    voice: track(new File(['one'], 'صوت.wav', { type: 'audio/wav' })),
    music: track(new File(['second'], 'bed.ogg', { type: 'audio/ogg; codecs=opus' })),
  });
  const restored = await readProject(bundle, decode);
  expect(restored.project.voiceStart).toBe(5);
  expect(restored.tracks.voice?.name).toBe('صوت.wav');
  expect(await restored.tracks.voice?.file.text()).toBe('one');
  expect(restored.tracks.music?.file.type).toBe('audio/ogg');
  expect(await restored.tracks.music?.file.text()).toBe('second');
});

it('rejects incomplete, extra and oversized data before decoding any attachment', async () => {
  const parse = vi.fn(decode);
  const bundle = audioProject(sample, { music: track(new File(['bytes'], 'sample.wav')) });
  for (const broken of [bundle.slice(0, -1), new Blob([bundle, 'extra']), new Blob(['MADARAV1', new Uint8Array([255,255,255,255])])]) {
    await expect(readProject(broken, parse)).rejects.toThrow();
  }
  expect(parse).not.toHaveBeenCalled();
  await expect(readProject(bundle, async () => { throw Error('invalid audio'); })).rejects.toThrow('invalid audio');
});

it('never restores a non-audio filename verbatim for subsequent downloads', async () => {
  const bundle = audioProject(sample, { voice: track(new File(['bytes'], '../script.cmd')) });
  const restored = await readProject(bundle, decode);
  expect(restored.tracks.voice?.name).not.toMatch(/[\\/]/);
  expect(restored.tracks.voice?.name).toMatch(/\.audio$/);
  expect(restored.tracks.music).toBeUndefined();
});
