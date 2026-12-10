/**
 * The build-time deploy step's pure parts (DESIGN §10, §10.1, §10.2; C16-R2): config validation
 * and defaults, the allowlist and CSP, the outside-sends check, the web manifest and
 * `version.json`. Node-side: imported by the build, never by the browser bundle.
 */
export { DeployConfigError, DEPLOY_CONFIG_SCHEMA_URL, parseDeployConfig } from './config.js';
export type { DeployConfig } from './config.js';
export {
  BOOT_SCRIPT,
  GITHUB_API_ORIGIN,
  buildAllowlist,
  buildCsp,
  hashBootScript,
  toOrigin,
} from './allowlist.js';
export type { AllowlistEntry, PluginDescriptor } from './allowlist.js';
export { assertOutsideSends, checkOutsideSends } from './outside-sends.js';
export type { OutsideSendsEntry, OutsideSendsProblem } from './outside-sends.js';
export { DEFAULT_THEME_COLOR, ICON_SIZES, buildManifest } from './manifest.js';
export type { ManifestIcon, WebManifest } from './manifest.js';
export { buildVersionInfo, readGitFacts } from './version.js';
export type { GitFacts, VersionInfo } from './version.js';
