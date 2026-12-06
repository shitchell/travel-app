// The phone check's laptop side: serves the test page, runs the relay's host side, watches the
// phone over adb, runs the sleep test and sends its two pushes. Started by `kit start`.
//
//   node server.mjs           serve (reads <work>/session.json; the password only from the env)
//   node server.mjs init      write a new <work>/session.json (mode 600, no password); reads
//                             PC_SERIAL, PC_SERIALNO and PC_WEBAPKS (newline-separated) from the env
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPassword, resolveConfig } from './lib/env.mjs';
import { encrypt, vapid } from './lib/push.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = resolveConfig();
const W = cfg.PHONE_CHECK_DIR;
const SESSION = path.join(W, 'session.json');
const PORT = Number(cfg.PHONE_CHECK_PORT);
const ADB = cfg.ADB;

if (process.argv[2] === 'init') {
  fs.mkdirSync(W, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const session = {
    room: `trip/spike/phone-${crypto.randomBytes(4).toString('hex')}`,
    key: crypto.randomBytes(32).toString('hex'),
    vapidPrivate: privateKey.export({ format: 'jwk' }),
    vapidPublic: publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-65)
      .toString('base64url'),
    token: `check-${crypto.randomBytes(3).toString('hex')}`,
    port: PORT,
    serial: process.env.PC_SERIAL || '',
    serialno: process.env.PC_SERIALNO || '',
    startedAt: new Date().toISOString(),
    webapks: (process.env.PC_WEBAPKS || '').split('\n').filter(Boolean),
  };
  fs.rmSync(SESSION, { force: true });
  fs.writeFileSync(SESSION, JSON.stringify(session, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(SESSION, 0o600);
  process.exit(0);
}

const S = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
const NO_RELAY = cfg.PHONE_CHECK_NO_RELAY === '1';
const PASS = NO_RELAY ? '' : readPassword();
const RELAY_URL = NO_RELAY ? '' : cfg.RELAY_URL;
const ROOM_HEX = S.room.split('phone-')[1];
const EXPIRES = new Date(Date.parse(S.startedAt) + 12 * 3600 * 1000).toISOString();
const TICK_MS = Number(cfg.PHONE_CHECK_TICK_S) * 1000;
const DOZE_POLL_MS = Number(cfg.PHONE_CHECK_DOZE_POLL_S) * 1000;
const DOZE_MAX_MS = Number(cfg.PHONE_CHECK_DOZE_MAX_MIN) * 60 * 1000;

// --- logging: every line written anywhere goes through redact() ------------------------------

const secrets = [PASS, S.key, RELAY_URL].filter((s) => s && s.length >= 4);
const redact = (text) => {
  let s = String(text);
  for (const x of secrets) s = s.split(x).join('<hidden>');
  return s;
};
const clock = (d = new Date()) => d.toTimeString().slice(0, 8);
const log = (msg) => process.stdout.write(redact(`${new Date().toISOString()} ${msg}`) + '\n');
const feed = (sentence) => {
  fs.appendFileSync(path.join(W, 'feed.log'), redact(`${clock()}  ${sentence}`) + '\n');
};
const seenIds = new Set();
try {
  for (const line of fs.readFileSync(path.join(W, 'events.jsonl'), 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (e.id) seenIds.add(e.id);
    } catch {
      // a torn line: skip it
    }
  }
} catch {
  // no events yet
}
const events = [];
function event(src, kind, fields = {}, sentence) {
  const e = { t: new Date().toISOString(), src, kind, ...fields };
  e.src = src;
  e.kind = kind;
  events.push(e);
  fs.appendFileSync(path.join(W, 'events.jsonl'), redact(JSON.stringify(e)) + '\n');
  if (sentence) feed(sentence);
  return e;
}
process.on('uncaughtException', (err) => log(`error: ${err && err.stack}`));
process.on('unhandledRejection', (err) => log(`error: ${err && err.stack}`));

// --- adb, always bounded and never blocking the server -----------------------------------------

function adb(args, serial = S.serial) {
  const argv = serial ? ['-s', serial, ...args] : args;
  return new Promise((resolve) => {
    execFile(ADB, argv, { timeout: 10000, encoding: 'utf8' }, (err, stdout) => {
      resolve({ ok: !err, out: stdout || '' });
    });
  });
}
const devices = async () => {
  const r = await adb(['devices'], '');
  return r.out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2)
    .map(([serial, state]) => ({ serial, state }));
};
const saveSession = () => {
  const tmp = `${SESSION}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(S, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, SESSION);
};

// --- phone events: what the owner sees in the laptop window -----------------------------------

const netWords = (n) =>
  ({ wifi: 'Wi-Fi', cellular: 'mobile data', none: 'no network' })[n] || 'an unknown network';
const pushLabel = (tag) => (tag === 'pc-normal' ? 'normal message' : 'urgent message');
function sentenceFor(e) {
  switch (e.kind) {
    case 'storage':
      return `Storage kept: ${e.after ? 'yes' : 'no'} (as ${e.standalone ? 'installed app' : 'browser tab'}).`;
    case 'scan':
      return e.value === undefined
        ? 'The phone has no built-in code reader.'
        : `The phone read the code. Matches the laptop: ${e.match ? 'yes' : 'no'}.`;
    case 'relay-connect':
      return `Relay: the phone connected over ${netWords(e['net'])}.`;
    case 'relay-reopen':
      return (
        `Relay: the phone reopened over ${netWords(e['net'])}. Sent while it was closed: ${e.expected}. ` +
        `Received: ${e.received}. Missing: ${(e.missing || []).length}. Doubled: ${e.doubled}.`
      );
    case 'relay-done':
      return 'Relay test done on the phone.';
    case 'answer':
      return `Answer saved: ${e.a}.`;
    case 'outbox-saved':
      return 'The phone saved a test edit. It goes out when the connection is back.';
    case 'sync-fired':
      return 'The phone is trying to send the saved edit.';
    case 'sync-flushed':
      return 'The phone sent the saved edit.';
    case 'sync-failed':
      return "The phone couldn't send the saved edit yet. It tries again later.";
    case 'notify-permission':
      return `Notifications on the phone: ${{ granted: 'allowed', denied: 'blocked' }[e.state] || 'not decided yet'}.`;
    case 'push-shown':
      return `The phone showed the ${pushLabel(e.tag)}.`;
    case 'psync-register':
      return 'The phone asked for a daily background refresh.';
    case 'psync-ran':
      return 'The background refresh ran on the phone.';
    default:
      return '';
  }
}
function phoneEvent(e) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.kind) return null;
  if (seenIds.has(e.id)) return e.id;
  seenIds.add(e.id);
  const phoneT = e.t;
  const kind = String(e.kind);
  const rest = Object.fromEntries(
    Object.entries(e).filter(([k]) => !['t', 'src', 'kind'].includes(k)),
  );
  event('phone', kind, { ...rest, phoneT }, sentenceFor(e));
  if (kind === 'push-shown') checkSleepDone();
  if (kind === 'psync-register') setTimeout(() => void readRefreshSchedule(), 5000);
  return e.id;
}

// --- HTTP --------------------------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};
const send = (res, code, body, headers = {}) => {
  res.writeHead(code, headers);
  res.end(body);
};
const json = (res, obj, headers = {}) =>
  send(res, 200, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });
const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= 1e6) chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
function file(res, p, type, extra = {}) {
  fs.readFile(p, (err, data) => {
    if (err) return send(res, 404, 'not found');
    send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...extra });
  });
}
const PAGE = new Set([
  'index.html',
  'app.js',
  'sw.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
]);

// Only the phone (through adb reverse) and this machine's own tools, by name: a web page in the
// laptop browser cannot reach /session through some other name that resolves to this machine.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
async function handle(req, res) {
  if (!HOSTS.has(String(req.headers.host))) return send(res, 403, 'forbidden');
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  if (req.method === 'GET') {
    if (p === '/health') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    if (p === '/session') {
      return json(
        res,
        {
          port: PORT,
          room: S.room,
          key: S.key,
          user: cfg.TRIP_MQTT_USER,
          url: RELAY_URL || null,
          pass: PASS || null,
          vapidPublic: S.vapidPublic,
          expiresAt: EXPIRES,
        },
        { 'Cache-Control': 'no-store' },
      );
    }
    if (p === '/mqtt.esm.js') {
      return file(
        res,
        path.join(W, 'deps', 'node_modules', 'mqtt', 'dist', 'mqtt.esm.js'),
        TYPES['.js'],
      );
    }
    if (p === '/qr.png') return file(res, path.join(W, 'qr.png'), 'image/png');
    if (p === '/phone-check.ics') {
      return file(res, path.join(W, 'phone-check.ics'), 'text/calendar; charset=utf-8', {
        'Content-Disposition': 'attachment; filename=phone-check.ics',
      });
    }
    const name = p === '/' ? 'index.html' : p.slice(1);
    if (PAGE.has(name)) {
      return file(res, path.join(here, 'page', name), TYPES[path.extname(name)]);
    }
    return send(res, 404, 'not found');
  }
  if (req.method !== 'POST') return send(res, 405, 'no');
  const body = await readBody(req);
  if (p === '/event') {
    const list = Array.isArray(body) ? body : [body];
    const have = list.map(phoneEvent).filter(Boolean);
    return json(res, { ok: true, have: [...new Set(have)] });
  }
  if (p === '/scan') {
    const value = body && typeof body.value === 'string' ? body.value : '';
    const match = value === S.token;
    event('laptop', 'scan', { value, match });
    return json(res, { match });
  }
  if (p === '/sub') {
    if (!body || typeof body.endpoint !== 'string' || !body.keys) {
      return send(res, 400, 'bad subscription');
    }
    fs.writeFileSync(path.join(W, 'sub.json'), JSON.stringify(body) + '\n', { mode: 0o600 });
    event(
      'laptop',
      'push-sub',
      { origin: new URL(body.endpoint).origin },
      'The phone can now get messages from the laptop.',
    );
    return json(res, { ok: true });
  }
  if (p === '/sleep-start') {
    startSleepTest();
    return json(res, { ok: true });
  }
  if (p === '/flush') {
    const ops = body && Array.isArray(body.ops) ? body.ops : [];
    event(
      'laptop',
      'flush',
      { n: body && body.n, ids: ops.map((o) => o && o.id) },
      "The phone's saved test edit reached the laptop.",
    );
    return json(res, { ok: true });
  }
  return send(res, 404, 'not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    log(`request error: ${err && err.message}`);
    if (!res.headersSent) send(res, 500, 'error');
  });
});
server.on('error', (err) => {
  log(`can't serve on port ${PORT}: ${err && err.message}`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  fs.writeFileSync(path.join(W, 'server.pid'), `${process.pid}\n`);
  log(`serving on port ${PORT}`);
});

// --- relay host side ----------------------------------------------------------------------------

const timers = [];
const clients = [];
let seq = 0;
let lastRelayError = 0;
const aesKey = Buffer.from(S.key, 'hex');
function seal(topic, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  c.setAAD(Buffer.from(topic));
  const ct = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]);
}
function open(topic, buf) {
  const d = crypto.createDecipheriv('aes-256-gcm', aesKey, buf.subarray(0, 12));
  d.setAAD(Buffer.from(topic));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]));
}
function relayError(err) {
  log(`relay error: ${err && err.message}`);
  if (Date.now() - lastRelayError > 60000) {
    lastRelayError = Date.now();
    feed("The laptop can't reach the relay right now. It keeps trying.");
  }
}
function startRelay() {
  let mqtt;
  try {
    mqtt = createRequire(path.join(W, 'deps', 'package.json'))('mqtt');
  } catch {
    log('relay off: the mqtt package is not installed');
    feed('The relay part is off on the laptop (its helper is not installed).');
    return;
  }
  const base = {
    username: cfg.TRIP_MQTT_USER,
    password: PASS,
    reconnectPeriod: 5000,
    connectTimeout: 15000,
  };
  const pub = mqtt.connect(RELAY_URL, {
    ...base,
    clientId: `pc-${crypto.randomBytes(4).toString('hex')}-pub`,
    clean: true,
  });
  pub.on('error', relayError);
  pub.on('connect', () => log('relay: publisher connected'));
  clients.push(pub);
  const sub = mqtt.connect(RELAY_URL, {
    ...base,
    clientId: `pc-${ROOM_HEX}-host`,
    clean: false,
    manualConnect: true,
  });
  sub.on('message', (topic, msg) => {
    let body;
    try {
      body = open(topic, msg);
    } catch (err) {
      return log(`relay: an op that didn't decrypt (${err.message})`);
    }
    event(
      'laptop',
      'relay-op',
      { ...body },
      `The laptop got a message from the phone over ${netWords(body['net'])}.`,
    );
  });
  sub.on('connect', (ack) => {
    log(`relay: host subscriber connected (session kept: ${ack.sessionPresent})`);
    sub.subscribe(`${S.room}/ops`, { qos: 1 }, (err) => err && relayError(err));
  });
  sub.on('error', relayError);
  sub.connect();
  clients.push(sub);
  timers.push(
    setInterval(() => {
      if (!pub.connected) return;
      seq += 1;
      const at = new Date().toISOString();
      const ackTopic = `${S.room}/ack`;
      const bundleTopic = `${S.room}/bundle`;
      pub.publish(ackTopic, seal(ackTopic, { seq, at }), { qos: 1 }, (err) => {
        if (err) return relayError(err);
        pub.publish(
          bundleTopic,
          seal(bundleTopic, { v: seq, at }),
          { qos: 1, retain: true },
          (e) => {
            if (e) relayError(e);
          },
        );
      });
    }, TICK_MS),
  );
  event('laptop', 'relay-start', {}, 'The laptop is sending test messages through the relay.');
}

// --- phone watchdog ----------------------------------------------------------------------------

let phoneLost = false;
let watchBusy = false;
const appSeen = new Set(S.webapks || []);
async function findPhone() {
  for (const d of await devices()) {
    if (d.state !== 'device' || d.serial.startsWith('emulator-')) continue;
    const r = await adb(['shell', 'getprop', 'ro.serialno'], d.serial);
    if (r.ok && r.out.trim() === S.serialno) return d.serial;
  }
  if (!S.serialno) return '';
  const m = await adb(['mdns', 'services'], '');
  for (const line of m.out.split('\n')) {
    if (!line.includes('_adb-tls-connect') || !line.includes(`adb-${S.serialno}`)) continue;
    const address = line.trim().split(/\s+/).pop();
    if (!/^[\w.:-]+:\d+$/.test(address)) continue;
    const c = await adb(['connect', address], '');
    if (c.ok && /connected/.test(c.out) && !/failed|cannot/.test(c.out)) return address;
  }
  return '';
}
async function watch() {
  if (watchBusy) return;
  watchBusy = true;
  try {
    const list = await devices();
    const here = list.some((d) => d.serial === S.serial && d.state === 'device');
    if (!here) {
      if (!phoneLost) {
        phoneLost = true;
        event(
          'laptop',
          'phone-lost',
          {},
          "Phone lost. It comes back by itself when it's on the same Wi-Fi; if it doesn't, turn Wireless debugging back on.",
        );
      }
      const found = await findPhone();
      if (!found) return;
      if (found !== S.serial) {
        S.serial = found;
        saveSession();
      }
    }
    if (phoneLost) {
      phoneLost = false;
      event('laptop', 'phone-back', {}, 'Phone back.');
    }
    const r = await adb(['reverse', '--list']);
    if (r.ok && !r.out.includes(`tcp:${PORT} tcp:${PORT}`)) {
      await adb(['reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
    }
  } finally {
    watchBusy = false;
  }
}
async function watchApps() {
  if (phoneLost) return;
  const r = await adb(['shell', 'pm', 'list', 'packages']);
  if (!r.ok) return;
  for (const line of r.out.split('\n')) {
    const pkg = line.trim().replace(/^package:/, '');
    if (!pkg.startsWith('org.chromium.webapk.') || appSeen.has(pkg)) continue;
    appSeen.add(pkg);
    event('laptop', 'webapk-installed', { pkg }, 'The test app is installed on the phone.');
  }
}
timers.push(setInterval(() => void watch(), 5000));
timers.push(setInterval(() => void watchApps(), 30000));

// --- sleep test ---------------------------------------------------------------------------------

const sleep = { started: 0, last: null, deepSeen: false, sent: false, done: false, timer: null };
const deepWords = {
  ACTIVE: 'awake',
  INACTIVE: 'still, screen off',
  IDLE_PENDING: 'settling down',
  SENSING: 'settling down',
  LOCATING: 'settling down',
  IDLE: 'in deep sleep',
  IDLE_MAINTENANCE: 'briefly awake for upkeep',
};
async function readSleepState() {
  const [deep, light, battery, power] = await Promise.all([
    adb(['shell', 'dumpsys', 'deviceidle', 'get', 'deep']),
    adb(['shell', 'dumpsys', 'deviceidle', 'get', 'light']),
    adb(['shell', 'dumpsys', 'battery']),
    adb(['shell', 'dumpsys', 'power']),
  ]);
  const reachable = deep.ok;
  const flag = (name) => new RegExp(`${name} powered: true`).test(battery.out);
  return {
    reachable,
    deep: reachable ? deep.out.trim() : null,
    light: light.ok ? light.out.trim() : null,
    plugged: battery.ok ? flag('AC') || flag('USB') : null,
    screen: (/mWakefulness=(\w+)/.exec(power.out) || [])[1] || null,
  };
}
function sleepSentence(st, old) {
  if (!st.reachable)
    return "The laptop can't reach the phone right now (that's fine during the sleep test).";
  const parts = [];
  if (!old || old.deep !== st.deep) {
    if (old && old.deep === 'IDLE' && st.deep !== 'IDLE') parts.push('Phone left deep sleep.');
    else parts.push(`Phone is ${deepWords[st.deep] || 'in an unknown state'}.`);
  }
  if (st.plugged && (!old || !old.plugged))
    parts.push('It is plugged in; unplug it for this test.');
  if (!parts.length) return '';
  return parts.join(' ');
}
async function pollSleep() {
  if (sleep.done) return;
  const st = await readSleepState();
  const old = sleep.last;
  const changed =
    !old || ['reachable', 'deep', 'light', 'plugged', 'screen'].some((k) => old[k] !== st[k]);
  if (changed) {
    sleep.last = st;
    event('laptop', 'sleep-state', st, sleepSentence(st, old) || undefined);
  }
  if (!sleep.sent && st.deep === 'IDLE') {
    sleep.deepSeen = true;
    void sendPushes({ deepSeen: true, reachable: true });
  } else if (!sleep.sent && Date.now() - sleep.started >= DOZE_MAX_MS) {
    void sendPushes({ deepSeen: false, reachable: st.reachable, note: 'deep sleep not seen' });
  }
  if (Date.now() - sleep.started > 3 * 3600 * 1000) finishSleep('3 hours passed');
}
function startSleepTest() {
  if (sleep.started) return;
  sleep.started = Date.now();
  event(
    'laptop',
    'sleep-start',
    {},
    'Sleep test started. The laptop watches for deep sleep and sends two messages once the phone is in it.',
  );
  void pollSleep();
  sleep.timer = setInterval(() => void pollSleep(), DOZE_POLL_MS);
  timers.push(sleep.timer);
}
async function sendPush(urgency) {
  const urgent = urgency === 'high';
  const sentAt = new Date().toISOString();
  const deep = sleep.last ? sleep.last.deep : null;
  let sub;
  try {
    sub = JSON.parse(fs.readFileSync(path.join(W, 'sub.json'), 'utf8'));
  } catch {
    event(
      'laptop',
      'push-sent',
      { urgency, sentAt, deep, status: null, error: 'no subscription' },
      "The laptop can't send the messages: the phone never allowed notifications (section 5).",
    );
    return false;
  }
  const tag = urgent ? 'pc-urgent' : 'pc-normal';
  const payload = JSON.stringify({
    title: urgent ? 'Trip check: urgent message' : 'Trip check: normal message',
    body: `Sent ${clock(new Date(sentAt))} (laptop time).`,
    tag,
    sentAt,
  });
  let status = null;
  let error;
  try {
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        TTL: '3600',
        Urgency: urgency,
        Authorization: vapid(sub.endpoint, S.vapidPrivate, S.vapidPublic),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
      },
      body: encrypt(sub.keys.p256dh, sub.keys.auth, payload, 256),
      signal: AbortSignal.timeout(15000),
    });
    status = r.status;
  } catch (err) {
    error = err.message;
  }
  const ok = status >= 200 && status < 300;
  event(
    'laptop',
    'push-sent',
    { urgency, tag, sentAt, deep, status, error },
    ok
      ? `Sent the ${pushLabel(tag)}.`
      : `The ${pushLabel(tag)} didn't go out (${status ? `answer ${status}` : 'no answer'}).`,
  );
  return ok;
}
async function sendPushes(why) {
  if (sleep.sent) return;
  sleep.sent = true;
  event('laptop', 'push-trigger', why);
  const first = await sendPush('high');
  const t = setTimeout(async () => {
    const second = await sendPush('normal');
    if (first && second)
      feed('Both messages are sent. Pick up the phone when you are ready, then open the app.');
    else if (first || second)
      feed('Only one message went out. Pick up the phone when you are ready, then open the app.');
    else feed('No message went out, so this test needs another try.');
  }, 60000);
  timers.push(t);
}
// Chrome turns the page's periodic background sync into an Android job; read when it may first run
// (spike 3: about a day out). Its job is Chrome's background-task job that needs the network.
async function readRefreshSchedule() {
  const r = await adb(['shell', 'dumpsys', 'jobscheduler', 'com.android.chrome']);
  if (!r.ok) return;
  const jobs = [];
  let cur = null;
  for (const line of r.out.split('\n')) {
    if (/Service: com\.android\.chrome\/\S*BackgroundTaskJobService/.test(line)) cur = {};
    else if (cur && /Required constraints:/.test(line)) cur.network = /CONNECTIVITY/.test(line);
    else if (cur && /Run time: earliest=/.test(line)) {
      cur.earliest = (/earliest=([^,]+)/.exec(line) || [])[1];
      jobs.push(cur);
      cur = null;
    }
  }
  const net = jobs.find((j) => j.network);
  event(
    'laptop',
    'psync-schedule',
    { jobs },
    net
      ? `Chrome plans the background refresh for ${net.earliest.replace(/^\+/, '').replace(/\d+ms$/, '')} from now at the earliest.`
      : "Chrome's plan for the background refresh couldn't be read.",
  );
}
function checkSleepDone() {
  if (!sleep.started || sleep.done) return;
  const shown = new Set(events.filter((e) => e.kind === 'push-shown' && e.tag).map((e) => e.tag));
  if (shown.has('pc-urgent') && shown.has('pc-normal')) finishSleep('both messages shown');
}
function finishSleep(why) {
  if (sleep.done) return;
  sleep.done = true;
  clearInterval(sleep.timer);
  event('laptop', 'sleep-end', { why }, 'Sleep test finished.');
}

// --- start and stop -----------------------------------------------------------------------------

if (!NO_RELAY) startRelay();
void watch();

function shutdown() {
  for (const t of timers) {
    clearInterval(t);
    clearTimeout(t);
  }
  for (const c of clients) {
    try {
      c.end(false);
    } catch {
      // already closed
    }
  }
  server.close();
  server.closeAllConnections();
  log('stopped');
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', shutdown);
