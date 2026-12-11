/**
 * The CSP-strict page test (BUILD 6 deferred table, Ajv row; DESIGN 9, 10; residue R3-13;
 * design:D74, design:D87). A fixed page carrying the CSP the build generates for the empty config
 * (C16 re-pointed it: the policy is read from the shared test build's `dist-test/index.html`
 * `<meta>`, which `build:test` makes with `TRIP_CONFIG` unset, boot-script hash included), as a
 * `<meta>` only, imports the real built `packages/core/dist/validators.js`, calls every compiled validator
 * once, then runs spike 3's `new Ajv2020().compile()` control, which the CSP must block.
 *
 * Serving (this spec owns it): on the config's baseURL origin, every request the page makes is
 * fulfilled by `page.route` from a file (the web server behind that origin is never reached), with
 * no CSP response header, so the `<meta>` is what is tested:
 *   /, /index.html     tests/e2e/fixtures/csp-strict/index.html      (committed; its CSP `<meta>`
 *                      content replaced, as served, by the generated policy)
 *   /csp-strict.js     tests/e2e/fixtures/csp-strict/csp-strict.js   (committed; the page's script)
 *   /validators.js     packages/core/dist/validators.js              (@trip/core's build)
 *   /control.js        tests/e2e/fixtures/csp-strict/dist/control.js (esbuild bundle of the control)
 * Anything else is a 404, recorded and asserted absent.
 *
 * The page's script publishes `window.__csp` (CspResult below) once both phases are done.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { requireBaseURL } from './support/blank.js';
import { ROOT } from './support/spawn.js';

/** The shared empty-config test build (`pnpm run build:test`, run by the e2e web server). */
const BUILT_INDEX = join(ROOT, 'packages', 'app', 'dist-test', 'index.html');
/** The bundle's path on the page's origin (passed into page.evaluate, which can't close over it). */
const VALIDATORS_URL = '/validators.js';
const FIXTURE = join(ROOT, 'tests', 'e2e', 'fixtures', 'csp-strict');

const FILES: Readonly<Record<string, { file: string; type: string }>> = {
  '/': { file: join(FIXTURE, 'index.html'), type: 'text/html; charset=utf-8' },
  '/index.html': { file: join(FIXTURE, 'index.html'), type: 'text/html; charset=utf-8' },
  '/csp-strict.js': { file: join(FIXTURE, 'csp-strict.js'), type: 'text/javascript' },
  '/validators.js': {
    file: join(ROOT, 'packages', 'core', 'dist', 'validators.js'),
    type: 'text/javascript',
  },
  '/control.js': { file: join(FIXTURE, 'dist', 'control.js'), type: 'text/javascript' },
};

/** One `securitypolicyviolation` event, as the page records it. */
interface CspViolation {
  effectiveDirective: string;
  violatedDirective: string;
  blockedURI: string;
}

/** What the page's script publishes on `window.__csp` when it is done. */
interface CspResult {
  validators: {
    /** One entry per validator called, in call order. */
    calls: { id: string; result: unknown; threw: string | null }[];
    /** Violations seen while the validators ran. */
    violations: CspViolation[];
  };
  control: {
    threw: boolean;
    /** The thrown error's `name` (`EvalError` when the CSP blocks it), null when none. */
    errorName: string | null;
    /** Violations seen while the control ran. */
    violations: CspViolation[];
  };
}

type CspWindow = Window & { __csp?: CspResult };

const CSP_META = /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/i;

/** The policy the build generates for the empty config: the built page's one CSP `<meta>`. */
function generatedPolicy(): string {
  const html = readFileSync(BUILT_INDEX, 'utf8');
  const metas = html.match(new RegExp(CSP_META.source, 'gi')) ?? [];
  if (metas.length !== 1) throw new Error(`${BUILT_INDEX}: ${String(metas.length)} CSP metas`);
  const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(metas[0])?.[1];
  if (content === undefined) throw new Error(`${BUILT_INDEX}: the CSP meta has no content`);
  return content
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** The fixture page with its CSP `<meta>` carrying `policy` instead of its committed one. */
function withPolicy(html: Buffer, policy: string): Buffer {
  const text = html.toString('utf8');
  const meta = CSP_META.exec(text);
  if (meta === null) throw new Error('the fixture page has no CSP meta');
  const attr = policy.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const next = meta[0].replace(/\bcontent\s*=\s*"[^"]*"/i, `content="${attr}"`);
  return Buffer.from(text.replace(meta[0], next), 'utf8');
}

/** Every `schema/*.json` `$id`, read from disk. */
function schemaIds(): string[] {
  const dir = join(ROOT, 'schema');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { $id: string }).$id)
    .sort();
}

function readJson(...parts: string[]): unknown {
  return JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8')) as unknown;
}

/** Routes the origin to the files above; returns the paths that had no file (404s). */
async function serve(page: Page, origin: string): Promise<string[]> {
  const missing: string[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const entry = FILES[path];
    let body: Buffer | undefined;
    try {
      body = entry === undefined ? undefined : readFileSync(entry.file);
    } catch {
      body = undefined;
    }
    if (body !== undefined && entry?.type.startsWith('text/html') === true) {
      body = withPolicy(body, generatedPolicy());
    }
    if (entry === undefined || body === undefined) {
      if (!path.endsWith('.ico')) missing.push(path);
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
      return;
    }
    await route.fulfill({ status: 200, contentType: entry.type, body });
  });
  return missing;
}

/** Loads the page and waits for its published result, surfacing page errors on failure. */
async function load(
  page: Page,
  baseURL: string | undefined,
): Promise<{ result: CspResult; missing: string[] }> {
  const origin = new URL(requireBaseURL(baseURL)).origin;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const missing = await serve(page, origin);
  const response = await page.goto(`${origin}/`);
  expect(response?.headers()['content-security-policy'], 'no CSP response header').toBeUndefined();
  try {
    await page.waitForFunction(() => (window as CspWindow).__csp !== undefined, undefined, {
      timeout: 15_000,
    });
  } catch {
    throw new Error(
      `window.__csp was never published; page errors: ${JSON.stringify(errors)}; 404s: ${JSON.stringify(missing)}`,
    );
  }
  const result = await page.evaluate(() => (window as CspWindow).__csp as CspResult);
  return { result, missing };
}

test.describe('CSP-strict page', () => {
  test("the fixed page: exactly the build's generated empty-config policy as its one CSP meta, no inline script, one same-origin module script", async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(requireBaseURL(baseURL)).origin;
    await serve(page, origin);
    const response = await page.goto(`${origin}/index.html`);
    expect(response?.headers()['content-security-policy']).toBeUndefined();
    const dom = await page.evaluate(() => ({
      metas: [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')].map(
        (m) => ({ inHead: m.parentElement === document.head, content: m.getAttribute('content') }),
      ),
      scripts: [...document.querySelectorAll('script')].map((s) => ({
        type: s.type,
        text: s.textContent.trim(),
        resolved: s.src,
      })),
    }));
    const policy = generatedPolicy();
    // The generated policy names the boot script's hash and allows no eval.
    expect(policy).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]+=*'(;|$)/);
    expect(policy).not.toContain('unsafe-eval');
    expect(dom.metas).toEqual([{ inHead: true, content: policy }]);
    expect(dom.scripts).toHaveLength(1);
    expect(dom.scripts[0]?.type).toBe('module');
    expect(dom.scripts[0]?.text).toBe('');
    expect(new URL(dom.scripts[0]?.resolved ?? 'about:blank').origin).toBe(origin);
  });

  test('the control is blocked, then every validator runs once under the strict CSP, then the trips validator judges real fixtures', async ({
    page,
    baseURL,
  }) => {
    const { result, missing } = await load(page, baseURL);

    await test.step('(1) the control new Ajv2020().compile() threw EvalError with a script-src violation', () => {
      expect(result.control.threw).toBe(true);
      expect(result.control.errorName).toBe('EvalError');
      const scriptSrc = result.control.violations.filter((v) =>
        (v.effectiveDirective || v.violatedDirective).startsWith('script-src'),
      );
      expect(scriptSrc.length).toBeGreaterThan(0);
    });

    await test.step('(2) the validators are keyed by every schema $id, each called once, boolean, none threw, no violations', async () => {
      const ids = schemaIds();
      expect(ids.length).toBeGreaterThan(0);
      const keys = await page.evaluate(async (url) => {
        const mod = (await import(url)) as { validators: Record<string, unknown> };
        return Object.keys(mod.validators).sort();
      }, VALIDATORS_URL);
      expect(keys).toEqual(ids);
      expect(result.validators.calls.map((c) => c.id).sort()).toEqual(ids);
      for (const call of result.validators.calls) {
        expect(call.threw, `validator ${call.id} threw`).toBeNull();
        expect(typeof call.result, `validator ${call.id} returned`).toBe('boolean');
      }
      expect(result.validators.violations).toEqual([]);
    });

    await test.step('(3) urn:trip:schema:trips accepts the valid harbor visit and rejects the bad-date one', async () => {
      const valid = readJson(
        'tests/fixtures/valid/trip-settings/~demo/trips/2026-11-harbor-visit.json',
      );
      const invalid = readJson(
        'tests/fixtures/invalid/trip-bad-date/~demo/trips/2026-11-harbor-visit.json',
      );
      const verdicts = await page.evaluate(
        async ({ url, valid, invalid }) => {
          const mod = (await import(url)) as {
            validators: Record<string, (data: unknown) => unknown>;
          };
          const v = mod.validators['urn:trip:schema:trips'];
          if (v === undefined) throw new Error('no urn:trip:schema:trips validator');
          return { valid: v(valid), invalid: v(invalid) };
        },
        { url: VALIDATORS_URL, valid, invalid },
      );
      expect(verdicts).toEqual({ valid: true, invalid: false });
    });

    expect(missing, 'requests with no file behind them').toEqual([]);
  });

  test('the bundle shape: validators is frozen, each a function that sets .errors on a failure', async ({
    page,
    baseURL,
  }) => {
    await load(page, baseURL);
    const shape = await page.evaluate(async (url) => {
      const mod = (await import(url)) as {
        validators: Record<string, ((data: unknown) => boolean) & { errors?: unknown }>;
      };
      const v = mod.validators['urn:trip:schema:trips'];
      const failed = v === undefined ? null : v(42);
      return {
        frozen: Object.isFrozen(mod.validators),
        allFunctions: Object.values(mod.validators).every((f) => typeof f === 'function'),
        failed,
        errorsIsNonEmptyArray: Array.isArray(v?.errors) && (v.errors as unknown[]).length > 0,
      };
    }, VALIDATORS_URL);
    expect(shape).toEqual({
      frozen: true,
      allFunctions: true,
      failed: false,
      errorsIsNonEmptyArray: true,
    });
  });
});
