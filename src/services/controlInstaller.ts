import { controlWindowsFile, saveControlFile } from './ografControlDownloads';

import { installOrigin } from '../shared/controlOrigin';

// Only the public origin is provisioned. Never personalize binaries or export the browser session.
export async function downloadMadarControl(kind: 'graphics' | 'prompter', signal = new AbortController().signal) {
  const origin = installOrigin(window.location.origin);
  const name = kind === 'graphics' ? 'MadarGraphics' : 'MadarPrompter';
  const file = await controlWindowsFile(signal, kind);
  const { default: JSZip } = await import('jszip');
  signal.throwIfAborted();
  const zip = new JSZip();
  zip.file(name + '.exe', await file.arrayBuffer());
  zip.file('madar-origin.json', origin);
  const portable = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  signal.throwIfAborted();
  saveControlFile(portable, name + '-Portable.zip');
}
