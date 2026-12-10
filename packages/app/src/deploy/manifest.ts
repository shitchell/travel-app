/**
 * The web manifest from the config's `app` block (DESIGN §10.1; design:D94). Generic defaults:
 * "Trip", the generic theme colour and icons (residue C11-12); `start_url` and `scope` always
 * `./` (design:D187).
 */
import type { DeployConfig } from './config.js';

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

export interface WebManifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
}

/** The generic theme colour, the icons' background (residue C11-12). */
export const DEFAULT_THEME_COLOR = '#1f4e79';
/** The generic icon sizes the build emits (residue C11-12). */
export const ICON_SIZES = [192, 512] as const;

const iconSet = (): ManifestIcon[] =>
  ICON_SIZES.map((size) => ({
    src: `icons/icon-${String(size)}.png`,
    sizes: `${String(size)}x${String(size)}`,
    type: 'image/png',
    purpose: 'any',
  }));

export function buildManifest({ app: branding }: DeployConfig): WebManifest {
  const app = branding ?? {};
  const color = app.themeColor ?? DEFAULT_THEME_COLOR;
  return {
    name: app.name ?? 'Trip',
    short_name: app.shortName ?? 'Trip',
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: color,
    theme_color: color,
    icons: iconSet(),
  };
}
