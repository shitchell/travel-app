// The outside-sends gate's body (usage and exit codes: the header of ./outside-sends). The checks
// are packages/app/src/deploy/'s, loaded through vite's module runner (they are TypeScript).
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXAMPLE = join(ROOT, 'tests', 'fixtures', 'deploy', 'example-config.json');

function usage(message) {
  console.error(`outside-sends: ${message}`);
  console.error('usage: outside-sends [--list <list.json>] [<config.json>...]');
  process.exit(2);
}

let listFile;
const configs = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--list') {
    listFile = args[++i];
    if (listFile === undefined || listFile === '') usage('--list needs a file');
  } else if (arg.startsWith('-')) {
    usage(`unknown option: ${arg}`);
  } else {
    configs.push(arg);
  }
}

const build = (await runnerImport(join(ROOT, 'packages', 'app', 'src', 'deploy', 'build.ts')))
  .module;
const { buildAllowlist, checkOutsideSends } = (
  await runnerImport(join(ROOT, 'packages', 'app', 'src', 'deploy', 'index.ts'))
).module;

let list;
try {
  list = build.readOutsideSendsList(resolve(listFile ?? build.DEFAULT_OUTSIDE_SENDS));
} catch (e) {
  console.error(`outside-sends: ${e.message}`);
  process.exit(1);
}

const targets = configs.length > 0 ? configs.map((c) => resolve(c)) : [undefined, EXAMPLE];
let failed = false;
for (const target of targets) {
  const name = target ?? 'the empty config {}';
  let config;
  try {
    config = build.readDeployConfigFile(target);
  } catch (e) {
    console.error(`outside-sends: ${e.message}`);
    failed = true;
    continue;
  }
  for (const problem of checkOutsideSends(buildAllowlist(config, build.BUILTIN_PLUGINS), list)) {
    console.error(`outside-sends: ${name}: ${problem.message}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
