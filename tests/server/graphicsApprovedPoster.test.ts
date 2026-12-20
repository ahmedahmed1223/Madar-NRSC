import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { readApprovedGrafPoster } from '../../src/server/graphicsApprovedPoster';

it('does not substitute an image when an approved package declares no thumbnail', async () => {
  const zip = new JSZip();
  zip.file('sample.ograf.json', JSON.stringify({ thumbnails: [] }));
  zip.file('image.png', 'not a fallback thumbnail');
  expect(await readApprovedGrafPoster(await zip.generateAsync({ type: 'nodebuffer' }))).toBeNull();
});

it('refuses non-PNG bytes in the manifest thumbnail', async () => {
  const zip = new JSZip();
  zip.file('sample.ograf.json', JSON.stringify({ thumbnails: [{ file: 'image.png' }] }));
  zip.file('image.png', Buffer.from('GIF89a'));
  await expect(readApprovedGrafPoster(await zip.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('Invalid certified still image');
});
