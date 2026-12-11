/**
 * The deployment's `config.json`, read by the page at start (DESIGN §10.1; design:D90,
 * design:D187; C16-R10). Fetched relative to the page; a missing, unreadable, non-JSON or invalid
 * file is the empty config, and the app boots as usual.
 *
 * Browser-side, so no Ajv: the strict CSP allows no code generation, and the build already
 * validated the file it wrote against `schema/deploy-config.json`. This is a small hand check of
 * what the browser reads (today only `source`), refusing the whole file on anything unexpected.
 */

/** What the page uses of the config: the data repo and bundle branch offered at pairing. */
export interface RuntimeConfig {
  source?: { kind: 'github'; repo: string; branch: string };
}

/** The config's top-level keys (`schema/deploy-config.json`); any other key refuses the file. */
const KEYS = new Set([
  'v',
  'relay',
  'push',
  'source',
  'seeders',
  'tiles',
  'extraHosts',
  'plugins',
  'app',
]);
/** `schema/deploy-config.json`'s `source.repo` pattern. */
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A raw config's runtime part, or the empty config when it isn't a valid config. */
export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  if (!isObj(raw)) return {};
  if (Object.keys(raw).some((k) => !KEYS.has(k))) return {};
  if (raw['v'] !== undefined && raw['v'] !== 1) return {};
  const src = raw['source'];
  if (src === undefined) return {};
  if (!isObj(src) || Object.keys(src).some((k) => !['kind', 'repo', 'branch'].includes(k))) {
    return {};
  }
  const { kind, repo, branch } = src;
  if (kind !== 'github' || typeof repo !== 'string' || !REPO.test(repo)) return {};
  if (typeof branch !== 'string' || branch === '') return {};
  return { source: { kind, repo, branch } };
}

/** Fetches `./config.json`; any failure is the empty config. Never rejects. */
export async function loadRuntimeConfig(
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<RuntimeConfig> {
  try {
    const res = await fetchFn('./config.json', { cache: 'no-cache' });
    if (!res.ok) return {};
    return parseRuntimeConfig(JSON.parse(await res.text()) as unknown);
  } catch {
    return {};
  }
}

/** The pairing form's prefill from a config's `source` (C15's `prefill`), if it has one. */
export function prefillOf(
  config: RuntimeConfig,
): { repo: string; bundleBranch: string } | undefined {
  return config.source === undefined
    ? undefined
    : { repo: config.source.repo, bundleBranch: config.source.branch };
}
