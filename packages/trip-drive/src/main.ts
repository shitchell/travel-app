/**
 * The `trip-drive` bin (bin/trip-drive.js imports this; plan v0.1 C0; design:D196).
 *
 *   trip-drive screen [--url <url>]   print a page's accessibility tree; with no URL, the blank
 *                                     fixture page, served for the call (a one-step session, R4-17)
 *   trip-drive serve-blank [--port N] serve the blank fixture page until stopped (the e2e runner's
 *                                     web server)
 *   trip-drive journey <file.yaml> [--json]
 *                                     replay a journey file (C12); `--json` prints the report on
 *                                     stdout; exit 0 when it passed, 1 when it failed
 *   trip-drive walk <data dir> [--user <~name>] [--json]
 *                                     serve the test build on a data dir and walk it by taps
 *                                     (chunk 24): every route reached, its screen and findings;
 *                                     exit 0 with no findings, 1 with findings, 2 on usage error
 *   trip-drive inspect <route> [--data <dir>] [--user <~name>] [--json]
 *                                     every visible element's computed look on a route (fonts,
 *                                     spacing, contrast, box, overflow) and a summary; default
 *                                     data: the journeys' demo fixture data
 */
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { BROWSER_ENV, openSession } from './index.js';
import { formatInspect, runInspect } from './inspect.js';
import { formatReport, runJourney } from './journey.js';
import { serveBlank } from './serve.js';
import { formatWalk, runWalk, UsageError } from './walk.js';

/** The workspace root, from this package's built (or source) module. */
const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));

const USAGE =
  'usage: trip-drive screen [--url <url>] | trip-drive serve-blank [--port N] |' +
  ' trip-drive journey <file.yaml> [--json] |\n' +
  '       trip-drive walk <data dir> [--user <~name>] [--json] |' +
  ' trip-drive inspect <route> [--data <dir>] [--user <~name>] [--json]\n' +
  '       journey steps include the world verbs offline, online and throttle: slow-3g|fast-3g|none\n';

/** The positional arguments: everything that is neither a flag nor a flag's value. */
function positionals(args: string[], valued: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (valued.includes(a)) i++;
    else if (!a.startsWith('--')) out.push(a);
  }
  return out;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined) throw new Error(`${name} needs a value`);
  return value;
}

async function screen(args: string[]): Promise<number> {
  const url = option(args, '--url');
  const server = url === undefined ? await serveBlank() : undefined;
  const browser = await chromium.launch({ env: BROWSER_ENV });
  try {
    const session = await openSession({ browser, baseURL: url ?? server?.url ?? '' });
    process.stdout.write(`${await session.screen()}\n`);
    await session.close();
    return 0;
  } finally {
    await browser.close();
    await server?.close();
  }
}

async function serve(args: string[]): Promise<number> {
  const port = Number(option(args, '--port') ?? '0');
  const server = await serveBlank(port);
  process.stdout.write(`trip-drive: serving the blank page at ${server.url}\n`);
  await new Promise<void>((resolve) => {
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
  });
  await server.close();
  return 0;
}

async function journey(args: string[]): Promise<number> {
  const json = args.includes('--json');
  const files = args.filter((a) => a !== '--json');
  const [file] = files;
  if (file === undefined || files.length !== 1 || file.startsWith('-')) {
    process.stderr.write(USAGE);
    return 2;
  }
  const report = await runJourney(file);
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.ok ? 0 : 1;
}

async function walk(args: string[]): Promise<number> {
  const rest = positionals(args, ['--user']);
  const [dir] = rest;
  if (dir === undefined || rest.length !== 1) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const report = await runWalk({ root: WORKSPACE, dataDir: dir, user: option(args, '--user') });
    process.stdout.write(
      args.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatWalk(report),
    );
    return report.ok ? 0 : 1;
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`trip-drive walk: ${err.message}\n${USAGE}`);
    return 2;
  }
}

async function inspect(args: string[]): Promise<number> {
  const rest = positionals(args, ['--data', '--user']);
  const [route] = rest;
  if (route === undefined || rest.length !== 1 || !route.startsWith('#/')) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const report = await runInspect({
      root: WORKSPACE,
      route,
      dataDir: option(args, '--data'),
      user: option(args, '--user'),
    });
    process.stdout.write(
      args.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatInspect(report),
    );
    return 0;
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`trip-drive inspect: ${err.message}\n${USAGE}`);
    return 2;
  }
}

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'screen') return screen(rest);
  if (command === 'serve-blank') return serve(rest);
  if (command === 'journey') return journey(rest);
  if (command === 'walk') return walk(rest);
  if (command === 'inspect') return inspect(rest);
  process.stderr.write(USAGE);
  return 2;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`trip-drive: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
