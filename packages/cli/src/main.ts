/** The `trip` bin's entry: runs the CLI on the process's arguments (bin/trip.js imports this). */
import { run } from './index.js';
import { processIo } from './pair.js';

// The terminal's width only when stdout is one (and reports a width): piped output prints the QR
// whatever its width.
const columns = process.stdout.isTTY ? process.stdout.columns : 0;
const io = columns > 0 ? { ...processIo, columns } : processIo;
const result = await run(process.argv.slice(2), io);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
