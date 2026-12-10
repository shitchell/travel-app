/**
 * The deployment config (DESIGN §10.1; design:D90; C16-R1, C16-R3): `config.json` validated
 * against `schema/deploy-config.json`, with the schema's public defaults applied. Node-side: read
 * by the build, never by the browser bundle (C16-R2).
 */
import { readFileSync } from 'node:fs';
import { createAjv } from '@trip/core';
import type { ErrorObject } from 'ajv/dist/2020.js';

export interface DeployConfig {
  v: 1;
  relay?: { url: string; topicRoot?: string };
  push?: { senderUrl?: string; vapidPublicKey?: string };
  source?: { kind: 'github'; repo: string; branch: string };
  seeders: { photon?: string; nominatim?: string; openMeteo?: string };
  tiles?: string;
  extraHosts?: string[];
  plugins?: { package: string; hosts?: string[] }[];
  app?: {
    name?: string;
    shortName?: string;
    themeColor?: string;
    icons?: 'default';
    baseUrl?: string;
  };
}

export class DeployConfigError extends Error {
  override name = 'DeployConfigError';
}

/** `schema/deploy-config.json`, from the repo root. */
export const DEPLOY_CONFIG_SCHEMA_URL = new URL(
  '../../../../schema/deploy-config.json',
  import.meta.url,
);

interface SchemaNode {
  default?: unknown;
  properties?: Record<string, SchemaNode>;
}

const schema = JSON.parse(readFileSync(DEPLOY_CONFIG_SCHEMA_URL, 'utf8')) as SchemaNode;
const validate = createAjv().compile(schema);

/** The schema's `default` for each property of `node` that has one. */
function defaultsOf(node: SchemaNode | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node?.properties ?? {})) {
    if (child.default !== undefined) out[key] = child.default;
  }
  return out;
}

function describeError(e: ErrorObject): string {
  const extra: unknown = e.params['additionalProperty'];
  const path = `${e.instancePath}${typeof extra === 'string' ? `/${extra}` : ''}` || '/';
  return `${path}: ${e.message ?? e.keyword}`;
}

/**
 * Validates a raw config and applies the public defaults: `v` 1, and each seeder and `tiles`
 * unless the config names its own. Throws a `DeployConfigError` naming each bad key's path.
 * Doesn't mutate `raw`.
 */
export function parseDeployConfig(raw: unknown): DeployConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new DeployConfigError('config.json: the config must be a JSON object');
  }
  if (!validate(raw)) {
    const problems = (validate.errors ?? []).map(describeError);
    throw new DeployConfigError(`config.json is invalid: ${problems.join('; ')}`);
  }
  const copy = structuredClone(raw) as Partial<DeployConfig>;
  const top = defaultsOf(schema);
  const seeders = { ...defaultsOf(schema.properties?.['seeders']), ...copy.seeders };
  return { ...top, ...copy, seeders } as DeployConfig;
}
