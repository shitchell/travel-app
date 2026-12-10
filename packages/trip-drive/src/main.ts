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
 */
import { chromium } from '@playwright/test';
import { BROWSER_ENV, openSession } from './index.js';
import { formatReport, runJourney } from './journey.js';
import { serveBlank } from './serve.js';

const USAGE =
  'usage: trip-drive screen [--url <url>] | trip-drive serve-blank [--port N] |' +
  ' trip-drive journey <file.yaml> [--json]\n';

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

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'screen') return screen(rest);
  if (command === 'serve-blank') return serve(rest);
  if (command === 'journey') return journey(rest);
  process.stderr.write(USAGE);
  return 2;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`trip-drive: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
