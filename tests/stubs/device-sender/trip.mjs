// A stand-in `trip` for tests/device/device-sender.bats: the three commands sender.mjs runs
// (`reminders operator-init`, `reminders serve`, `pair`), each logging its argv and whether the
// VAPID private key reached its environment (never the value) to $SENDER_STUB_DIR/calls.
// SENDER_STUB_SERVE=fail makes `serve` exit 3 before listening; SENDER_STUB_SERVE=hang makes it
// write its pid and then never print "listening" (a sender still starting).
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const dir = process.env['SENDER_STUB_DIR'];
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const vapid = process.env['TRIP_VAPID_PRIVATE_KEY'] === undefined ? 'no-vapid' : 'vapid';
appendFileSync(join(dir, 'calls'), `${args.join(' ')} [${vapid}]\n`);

if (args[0] === 'reminders' && args[1] === 'operator-init') {
  const path = join(flag('--config-dir'), 'push-operator.json');
  writeFileSync(path, `${JSON.stringify({ token: 'stub-operator-credential' })}\n`, {
    mode: 0o600,
  });
  process.stdout.write(`${JSON.stringify({ path, sha256: '0'.repeat(64) })}\n`);
} else if (args[0] === 'reminders' && args[1] === 'serve') {
  if (process.env['SENDER_STUB_SERVE'] === 'fail') {
    process.stderr.write('stub: cannot bind\n');
    process.exit(3);
  }
  writeFileSync(join(dir, 'serve.pid'), String(process.pid));
  if (process.env['SENDER_STUB_SERVE'] === 'hang') {
    setInterval(() => {}, 60_000);
  } else {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"sha":"0000000000000000000000000000000000000000"}');
    });
    server.listen(Number(flag('--port')), flag('--host'), () => {
      process.stdout.write(`listening http://127.0.0.1:${flag('--port')}\n`);
    });
    process.on('SIGTERM', () => {
      server.close();
      process.exit(0);
    });
  }
} else if (args[0] === 'pair') {
  writeFileSync(
    join(flag('--config-dir'), 'pairing.json'),
    `${JSON.stringify({ v: 1, room: 'stub-room', key: 'stub-key' })}\n`,
    { mode: 0o600 },
  );
  process.stdout.write(`${JSON.stringify({ v: 1, joinCode: 'trip1:{"stub":true}' })}\n`);
} else {
  process.stderr.write(`stub trip: unexpected ${args.join(' ')}\n`);
  process.exit(2);
}
