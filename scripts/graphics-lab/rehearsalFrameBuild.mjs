import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Used by both the local developer launcher and the portable packaging step.
export function buildNativeFrame() {
  return build({
    entryPoints: [fileURLToPath(new URL('rehearsalFrameNative.tsx', import.meta.url))],
    platform: 'browser', target: 'es2022', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true, minify: true, metafile: true, write: false,
  });
}
