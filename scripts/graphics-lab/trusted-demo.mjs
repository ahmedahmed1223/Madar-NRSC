// OGraf Studio v0.50.0 sample and web player, upstream commit 218385a1d9d8c59ca439fb5941b490b224991cc3.
// Only this vendor fixture is executed. These digests are an allowlist, not support for user-uploaded code.
export const fixtureManifest = "project-9b22415d-4fd0-4761-a638-277401136f63-rt.ograf.json";
export const demoFiles = Object.freeze({
  "ograf-player.js": "cc9e7e55d78f0f7d0a5ee2b12e00e632c09f25e6f3bef0bdbdf5962a2ba56928",
  "project-9b22415d-4fd0-4761-a638-277401136f63-rt.ograf.json": "13b42f558cd8d5fd1b4789bb6db33f983de0ea7c5d2b8403e33de4b9413981f9",
  "main.js": "8c92cbef4b95842ef0aaa152a6b18e4fef49111ec348bd4b8d6d5f4c513e5ddc",
  "assets/asset-4b171995-ee1f-41ff-917c-61b883886982.png": "6558779a2dc7e4f1abc4a8b0385a4206729d3fc780d5df41703e84eb26741e1f",
  "assets/asset-5849787c-ac59-4384-9364-177930db751e.png": "b1e92f8b83454ed56f1641c37e5f7f326bd622d030df40358de2f59704de997f",
  "assets/asset-6d810572-e78e-4c9f-ac49-f657d62b0bad.png": "698fda274643882dd4c12d681609922d4a700dec39536088d36de2a828236710",
  "assets/embedded-0.png": "9ab8374e77865606a2426e3d22628f717914472431de1d9d8ee9690d319850a0"
});

/** The ready-made local renderer and template remain separate from Madar source. */
export async function readTrustedDemo(directory) {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { join } = await import('node:path');
  return new Map(await Promise.all(Object.entries(demoFiles).map(async ([path, expected]) => {
    const bytes = await readFile(join(directory, path));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error('Unexpected OGraf file: ' + path);
    }
    return [path, bytes];
  })));
}
