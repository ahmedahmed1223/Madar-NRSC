import { storyOgrafTemplates } from '../../../src/shared/ografTemplateCatalog.mjs';

export const defaultTemplates = Object.freeze(storyOgrafTemplates.map(metadata => {
  const kind = metadata.main.slice(0, -'.mjs'.length);
  return { id: metadata.id, label: metadata.name, kind, manifest: kind + '.ograf.json', metadata };
}));
