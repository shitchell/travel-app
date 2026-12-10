/**
 * C16 · the web manifest from the config's `app` block (DESIGN §10.1 "Branding and the web
 * manifest come from config"; design:D94). Generic defaults: name and short name "Trip", the
 * generic theme colour and icons of residue C11-12. `start_url` and `scope` are always `./`
 * (design:D187). The theme colour drives `theme_color` and `background_color` both.
 */
import { describe, expect, it } from 'vitest';
import { buildManifest, parseDeployConfig } from './index.js';

const GENERIC_ICONS = [
  { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
];

describe('buildManifest', () => {
  it('gives the empty config the generic "Trip" manifest', () => {
    expect(buildManifest(parseDeployConfig({}))).toEqual({
      name: 'Trip',
      short_name: 'Trip',
      start_url: './',
      scope: './',
      display: 'standalone',
      background_color: '#1f4e79',
      theme_color: '#1f4e79',
      icons: GENERIC_ICONS,
    });
  });

  it('takes name, short name and theme colour from the app block', () => {
    const manifest = buildManifest(
      parseDeployConfig({
        app: { name: 'Example Trips', shortName: 'Trips', themeColor: '#0aa5b8', icons: 'default' },
      }),
    );
    expect(manifest).toMatchObject({
      name: 'Example Trips',
      short_name: 'Trips',
      theme_color: '#0aa5b8',
      background_color: '#0aa5b8',
      icons: GENERIC_ICONS,
    });
  });

  it('keeps start_url and scope at ./ whatever baseUrl says', () => {
    const manifest = buildManifest(parseDeployConfig({ app: { baseUrl: './' } }));
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
  });

  it('carries no config value other than the app block', () => {
    const manifest = buildManifest(
      parseDeployConfig({
        relay: { url: 'wss://relay.example.org/mqtt', topicRoot: 'trip' },
        source: { kind: 'github', repo: 'someone/travel-data', branch: 'bundle' },
      }),
    );
    expect(JSON.stringify(manifest)).not.toMatch(/example\.org|someone/);
  });
});
