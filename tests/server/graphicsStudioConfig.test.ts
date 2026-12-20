import { expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config';

const base = { NODE_ENV: 'production', APP_URL: 'https://news.example.org' };
it('keeps native authoring and requires an explicit separate origin for Studio projects', () => {
  expect(loadConfig(base)).toMatchObject({ graphicsUpstreamPilot: false, graphicsStudioUrl: undefined });
  const url = 'https://studio.example.org/';
  expect(loadConfig({ ...base, MADAR_OGRAF_STUDIO_URL: url })).toMatchObject({
    graphicsUpstreamPilot: true, graphicsStudioUrl: url,
  });
  expect(loadConfig({ ...base, MADAR_OGRAF_STUDIO_URL: url, MADAR_GRAPHICS_STUDIO_DRAFTS: 'false' }))
    .toMatchObject({ graphicsUpstreamPilot: false, graphicsStudioUrl: undefined });
  for (const address of ['http://localhost:4413', 'https://news.example.org:8443/', base.APP_URL,
    url + '?session=invalid', 'https://login:example@studio.example.org/']) {
    expect(() => loadConfig({ ...base, MADAR_OGRAF_STUDIO_URL: address })).toThrow(/OGraf/);
  }
  expect(() => loadConfig({ NODE_ENV: 'production', MADAR_OGRAF_STUDIO_URL: url })).toThrow(/OGraf/);
});
