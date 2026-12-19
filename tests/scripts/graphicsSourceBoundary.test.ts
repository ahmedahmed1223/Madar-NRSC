import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('keeps the Academy server and story preview independent from the graphics lab directory', async () => {
  const graphs = await Promise.all([
    build({ entryPoints: ['src/server/app.ts'], bundle: true, write: false, metafile: true, platform: 'node', packages: 'external', logLevel: 'silent' }),
    build({ entryPoints: ['src/components/bulletins/StoryOgrafPreview.tsx'], bundle: true, write: false, metafile: true, platform: 'browser', packages: 'external', logLevel: 'silent' }),
  ]);
  const labFiles = graphs.flatMap(result => Object.keys(result.metafile!.inputs))
    .filter(file => file.replaceAll('\\', '/').startsWith('scripts/graphics-lab/'));
  expect([...new Set(labFiles)].sort()).toEqual([]);
});
