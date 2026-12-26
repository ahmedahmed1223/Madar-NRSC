// SPDX-License-Identifier: AGPL-3.0-only
// Run once against a clean checkout of the Studio revision used by the certification job.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const pinned = '218385a1d9d8c59ca439fb5941b490b224991cc3';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('rev-parse', 'HEAD') !== pinned || git('status', '--porcelain')) throw Error('A clean pinned OGraf Studio checkout is required.');
const host = new URL(process.env.MADAR_ORIGIN);
if (host.origin !== process.env.MADAR_ORIGIN ||
    !(host.protocol === 'https:' || (host.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(host.hostname)))) {
  throw Error('Set MADAR_ORIGIN to the exact Madar origin, without a path.');
}
const root = join('apps', 'editor', 'src');
function change(file, ...changes) {
  const path = join(root, file);
  let text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  for (const [from, to] of changes) {
    if (text.split(from).length !== 2) throw Error('Incompatible upstream file ' + file);
    text = text.replace(from, to);
  }
  writeFileSync(path, text);
}
// Keep inline scripts disabled. Studio's disposable certification frame imports a
// generated local module. Release its bootstrap URL on success, failure or abort.
change('state/ografCompatibility.ts',
  // Chromium throttles the hidden child. Use the visible editor's frame clock
  // for both scheduling and cancellation without changing certification limits.
  ['  return { frame, window: realmWindow, document: realmDocument };',
   '  realmWindow.requestAnimationFrame = window.requestAnimationFrame.bind(window);\n  realmWindow.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);\n  return { frame, window: realmWindow, document: realmDocument };'],
  ['      script.remove();', '      if (script.src) URL.revokeObjectURL(script.src);\n      script.remove();'],
  ['    script.textContent = `', '    script.src = URL.createObjectURL(new Blob([`'],
  ['    `;\n    try {\n      realm.document.head.appendChild(script);',
   "    `], { type: 'text/javascript' }));\n    script.onerror = () => { cleanUp(); reject(new Error('Could not load the local certification module.')); };\n    try {\n      realm.document.head.appendChild(script);"]);
const adapter = readFileSync(new URL('./adapter.ts.txt', import.meta.url), 'utf8');
writeFileSync(join(root, 'madar.ts'), adapter.replace('__MADAR_ORIGIN__', JSON.stringify(host.origin)));
change('App.tsx', ['  useAutosave();', ''], ['  useAgentBridge();', ''],
  ['  useEffect(() => installSharedPlayoutAutoFollow(), []);', '']);
const main = join(root, 'main.tsx');
const entry = readFileSync(main, 'utf8').split('registerRendererPluginPolicy();');
if (entry.length !== 2) throw Error('Incompatible OGraf Studio entry point');
writeFileSync(main, entry[0] + `
import { startMadar } from './madar';
startMadar(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
});
`);
change('panels/Menubar.tsx',
  ["    setStatus('Saving editable document…');\n    try {", `    setStatus('جارٍ الحفظ في مدار…');
    try {
      if (mode === 'save' || mode === 'save-as') {
        await (await import('../madar')).saveToMadar();
        setStatus('Draft saved to Madar');
        return;
      }`],
  ['Save the current document. Choose a destination on the first save.', 'حفظ المسودة في مدار'],
  ['\n                  Save\n', '\n                  Save draft to Madar\n'],
  ['title="Choose a new filename and location for the current document."', 'hidden aria-hidden="true" style={{ display: "none" }}']);
