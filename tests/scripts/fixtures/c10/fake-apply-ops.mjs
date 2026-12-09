// A `trip` CLI for the C10 non-vacuity cases, run as `node fake-apply-ops.mjs <args>`: every
// command runs the real bundled CLI (path in C10_REAL_CLI) except `apply-ops`, which exits 0
// printing a success that looks real and writes nothing. A fold-ran check that passes with this
// CLI is vacuous (BUILD §4.5: the race test asserts the fold actually ran).
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const args = process.argv.slice(2);

if (args[0] === 'apply-ops') {
  const fold = {
    changed: [],
    files: {},
    diagnostics: {
      applied: 0,
      skipped: { count: 0, ops: [] },
      quarantined: { count: 0 },
      unterminated: [],
    },
    foldedThrough: {},
    machineDevices: [],
  };
  const out = {
    ok: true,
    write: args.includes('--write'),
    at: new Date().toISOString(),
    users: { '~demo': fold },
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}

const real = process.env['C10_REAL_CLI'];
if (real === undefined || real === '') {
  process.stderr.write('fake-apply-ops: C10_REAL_CLI is not set\n');
  process.exit(70);
}
const res = spawnSync(process.execPath, [real, ...args], { stdio: 'inherit' });
process.exit(res.status ?? 1);
