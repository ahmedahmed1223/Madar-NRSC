import pkg from '../../package.json' with { type: 'json' };

/** The package manifest is the single source of truth for the running app version. */
// Vite inlines the version at build time, so browser clients never download npm scripts or dependencies.
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : pkg.version;
