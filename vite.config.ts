import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import pkg from './package.json' with { type: 'json' };
import { offlineAirManifest } from './src/build/offlineAirManifest.ts';
import { appAssetsManifest } from './src/build/appAssetsManifest.ts';

export default defineConfig(() => {
  const imports = new Map<string, readonly string[]>();
  return {
    plugins: [
      {
        name: 'madar-static-imports',
        enforce: 'pre',
        generateBundle(_, bundle) {
          imports.clear();
          for (const chunk of Object.values(bundle)) {
            if (chunk.type === 'chunk') imports.set(chunk.fileName, chunk.imports);
          }
        },
      },
      {
        name: 'app-version-meta',
        transformIndexHtml(html) {
          return html.replace('</head>', `    <meta name="application-version" content="${pkg.version}" />\n  </head>`);
        },
      },
      react(),
      tailwindcss(),
      offlineAirManifest(),
      appAssetsManifest(),
    ],
    build: {
      modulePreload: {
        // A running JS host already loaded its static dependencies. Keep the
        // entry hints, CSS, dynamic imports and all genuinely new dependencies.
        resolveDependencies(_url, deps, { hostType, hostId }) {
          if (hostType !== 'js' || !imports.has(hostId)) return deps;
          const loaded = new Set<string>();
          function visit(id: string) {
            if (loaded.has(id)) return;
            loaded.add(id);
            imports.get(id)?.forEach(visit);
          }
          visit(hostId);
          return deps.filter(id => !loaded.has(id));
        },
      },
      rolldownOptions: {
        input: { app: path.resolve(import.meta.dirname, 'index.html'), offlineAir: path.resolve(import.meta.dirname, 'offline-air.html') },
        output: {
          // Shared imports are repeated across many screens. Keep the named lazy
          // entries for diagnostics and the service worker's name-hash contract.
          chunkFileNames: chunk => chunk.isDynamicEntry || chunk.isEntry
            ? 'assets/[name]-[hash].js'
            : 'assets/c-[hash].js',
          manualChunks(id) {
            if (id.includes('node_modules/lucide-react')) return 'lucide-icons';
          },
        },
      },
    },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
