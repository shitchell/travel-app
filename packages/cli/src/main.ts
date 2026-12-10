/** The `trip` bin's entry: runs the CLI on the process's arguments (bin/trip.js imports this). */
import { run } from './index.js';
import { processIo } from './pair.js';

const result = await run(process.argv.slice(2), processIo);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
