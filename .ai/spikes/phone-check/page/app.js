// The phone check's page. Every observation goes into the IndexedDB `log` store and to the
// laptop (POST /event) when it can; unsent ones are retried at load, every 30 s, on `online`
// and by "Send results to the laptop".
const $ = (id) => document.getElementById(id);
const t0 = performance.now();
const standalone = matchMedia('(display-mode: standalone)').matches;
const openedAs = standalone ? 'installed app' : 'browser tab';
const clock = (d = new Date()) => d.toTimeString().slice(0, 8);
const id = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const channel = new BroadcastChannel('phone-check');

// --- IndexedDB (same layout as sw.js) ----------------------------------------------------------

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('phone-check', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('log')) d.createObjectStore('log', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('outbox')) {
        d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      }
      if (!d.objectStoreNames.contains('cfg')) d.createObjectStore('cfg');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function store(name, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(name, mode);
    const q = fn(t.objectStore(name));
    t.oncomplete = () => resolve(q && q.result);
    t.onerror = () => reject(t.error);
  });
}
const cfgGet = (k) => store('cfg', 'readonly', (s) => s.get(k));
const cfgSet = (k, v) => store('cfg', 'readwrite', (s) => s.put(v, k));
const cfgDel = (k) => store('cfg', 'readwrite', (s) => s.delete(k));
const allLog = () => store('log', 'readonly', (s) => s.getAll());

// --- the laptop link -----------------------------------------------------------------------------

let laptopUp = false;
function netType() {
  if (!navigator.onLine) return 'none';
  return (navigator.connection && navigator.connection.type) || 'unknown';
}
const netWords = (n) =>
  ({ wifi: 'Wi-Fi', cellular: 'mobile data', none: 'offline' })[n] || 'unknown';
function showStatus() {
  $('status').textContent =
    `Laptop: ${laptopUp ? 'connected' : 'not reachable'} · ` +
    `Network: ${netWords(netType())} · Opened as: ${openedAs}`;
}
async function post(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`the laptop answered ${r.status}`);
  laptopUp = true;
  return r.json();
}
async function checkLaptop() {
  try {
    const r = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    laptopUp = r.ok;
  } catch {
    laptopUp = false;
  }
  showStatus();
  return laptopUp;
}
async function sendUnsent() {
  const unsent = (await allLog()).filter((e) => !e.sent);
  if (!unsent.length) return 0;
  const { have } = await post(
    '/event',
    unsent.map((e) => ({ ...e, sent: undefined })),
  );
  await store('log', 'readwrite', (s) => {
    for (const e of unsent) if (have.includes(e.id)) s.put({ ...e, sent: true });
  });
  return have.length;
}
async function record(kind, fields = {}) {
  const e = { id: id(), t: new Date().toISOString(), kind, ...fields, sent: false };
  await store('log', 'readwrite', (s) => s.put(e));
  sendUnsent()
    .catch(() => {
      laptopUp = false;
    })
    .finally(showStatus);
  return e;
}
async function retry() {
  if (await checkLaptop()) {
    await sendUnsent().catch(() => {
      // tried again in 30 s
    });
    const pending = await cfgGet('sleepPending');
    if (pending) {
      await post('/sleep-start')
        .then(() => cfgDel('sleepPending'))
        .catch(() => {
          // tried again in 30 s
        });
    }
  }
}

// --- 1. Storage -----------------------------------------------------------------------------------

async function storage() {
  const s = navigator.storage;
  if (!s || !s.persist) {
    $('storage-out').textContent = 'Storage kept: no (this browser has no way to ask).';
    return record('storage', { standalone, before: null, res: null, after: null, quota: null });
  }
  const before = await s.persisted();
  const res = await s.persist();
  const after = await s.persisted();
  const est = await s.estimate();
  $('storage-out').textContent = `Storage kept: ${after ? 'yes' : 'no'} (as ${openedAs})`;
  return record('storage', { standalone, before, res, after, quota: est.quota });
}

// --- 2. Scan -------------------------------------------------------------------------------------

let camera = null;
let scanTimer = null;
function stopCamera() {
  clearInterval(scanTimer);
  scanTimer = null;
  if (camera) for (const t of camera.getTracks()) t.stop();
  camera = null;
  $('video').hidden = true;
}
async function scan() {
  if (!('BarcodeDetector' in self)) {
    $('scan-out').textContent = 'This phone has no built-in code reader.';
    return record('scan', { formats: [] });
  }
  const formats = await self.BarcodeDetector.getSupportedFormats();
  const detector = new self.BarcodeDetector({ formats: ['qr_code'] });
  stopCamera();
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (err) {
    $('scan-out').textContent = `The camera didn't start (${err.name}).`;
    return;
  }
  const video = $('video');
  video.srcObject = camera;
  video.hidden = false;
  await video.play();
  const start = performance.now();
  $('scan-out').textContent = 'Point the camera at the code on the laptop.';
  scanTimer = setInterval(async () => {
    let found;
    try {
      found = await detector.detect(video);
    } catch {
      return;
    }
    if (!found.length || !scanTimer) return;
    const value = found[0].rawValue;
    const msToRead = Math.round(performance.now() - start);
    stopCamera();
    let match;
    try {
      match = (await post('/scan', { value })).match;
    } catch {
      match = null;
    }
    const said = match === null ? 'unknown (laptop not reachable)' : match ? 'yes' : 'no';
    $('scan-out').textContent = `Read: ${value}. Matches the laptop: ${said}`;
    await record('scan', { value, match, msToRead, formats });
  }, 250);
}

// --- 3. Relay on mobile data -----------------------------------------------------------------------

let client = null;
const hexBytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const te = new TextEncoder();
const td = new TextDecoder();
async function getSession(fetchNew) {
  if (fetchNew) {
    try {
      const r = await fetch('/session', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        const s = await r.json();
        await cfgSet('session', s);
        return s;
      }
    } catch {
      // the stored copy, below
    }
  }
  return cfgGet('session');
}
// Spike 4: two windows of one origin sharing the relay id knock each other off every few seconds,
// and the loser can take messages queued for the other. So only the window holding this lock
// connects; a newer visible window steals it, and the loser closes its connection for good.
let lockRelease = null;
async function takeRelayLock() {
  if (!navigator.locks || lockRelease) return;
  await new Promise((acquired) => {
    navigator.locks
      .request(
        'pc-relay',
        { steal: true },
        () =>
          new Promise((release) => {
            lockRelease = release;
            acquired();
          }),
      )
      .catch(() => {
        lockRelease = null;
        if (client) client.end(true);
        client = null;
        $('relay-out').textContent = 'The relay test moved to another window of this app.';
      });
  });
}
async function forget(text) {
  if (client) client.end(true);
  client = null;
  if (lockRelease) lockRelease();
  lockRelease = null;
  await cfgDel('session');
  $('relay-out').textContent = text;
}
async function startRelay(fetchNew) {
  if (client) return;
  const s = await getSession(fetchNew);
  if (!s) {
    $('relay-out').textContent = "The laptop isn't reachable. Turn Wi-Fi on and try again.";
    return;
  }
  if (!s.url) {
    $('relay-out').textContent = 'The relay part is off on the laptop.';
    return;
  }
  await takeRelayLock();
  const mod = await import('/mqtt.esm.js');
  const mqtt = mod.default || mod;
  const key = await crypto.subtle.importKey('raw', hexBytes(s.key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const seal = async (topic, obj) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: te.encode(topic) },
        key,
        te.encode(JSON.stringify(obj)),
      ),
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return out;
  };
  const open = async (topic, bytes) => {
    const b = new Uint8Array(bytes);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b.slice(0, 12), additionalData: te.encode(topic) },
      key,
      b.slice(12),
    );
    return JSON.parse(td.decode(pt));
  };
  const ackTopic = `${s.room}/ack`;
  const bundleTopic = `${s.room}/bundle`;
  const opsTopic = `${s.room}/ops`;
  const storedSeq = await cfgGet('lastSeq');
  const reopen = typeof storedSeq === 'number';
  const got = [];
  let firstAt = null;
  let bundleV = null;
  let n = (await cfgGet('opCount')) || 0;
  let judged = false;

  const c = mqtt.connect(s.url, {
    username: s.user,
    password: s.pass,
    clientId: `pc-${s.room.split('phone-')[1]}-phone`,
    clean: false,
    reconnectPeriod: 5000,
    connectTimeout: 15000,
    manualConnect: true,
  });
  client = c;
  // Attached before connecting: messages queued while the app was closed arrive with CONNACK.
  c.on('message', async (topic, msg, packet) => {
    if (!msg.length) return;
    let body;
    try {
      body = await open(topic, msg);
    } catch {
      return;
    }
    if (topic === ackTopic) {
      if (firstAt === null) firstAt = performance.now();
      got.push(body.seq);
      await cfgSet('lastSeq', body.seq);
    } else if (topic === bundleTopic && packet.retain && bundleV === null) {
      bundleV = body.v;
      if (reopen) setTimeout(() => void judge(), 1500);
      else if (typeof (await cfgGet('lastSeq')) !== 'number') await cfgSet('lastSeq', bundleV);
    }
  });
  async function judge() {
    if (judged) return;
    judged = true;
    const net = netType();
    const expectedSeqs = [];
    for (let q = storedSeq + 1; q <= bundleV; q += 1) expectedSeqs.push(q);
    const inRange = got.filter((q) => q > storedSeq && q <= bundleV);
    const missing = expectedSeqs.filter((q) => !inRange.includes(q));
    const doubled = inRange.length - new Set(inRange).size;
    const received = new Set(inRange).size;
    const msToFirst = firstAt === null ? null : Math.round(firstAt - t0);
    $('relay-out').textContent =
      `Reopened over ${netWords(net)}. Sent while it was closed: ${expectedSeqs.length}. ` +
      `Received: ${received}. Missing: ${missing.length}. Doubled: ${doubled}.`;
    await record('relay-reopen', {
      net,
      expected: expectedSeqs.length,
      received,
      missing,
      doubled,
      msToFirst,
    });
    if (net === 'cellular' && expectedSeqs.length >= 1) {
      await record('relay-done', { net });
      const shown = $('relay-out').textContent;
      await forget(`${shown} Relay test done. The test password is removed from this phone.`);
    }
  }
  let firstConnect = true;
  c.on('connect', async () => {
    const net = netType();
    c.subscribe(ackTopic, { qos: 1 });
    c.subscribe(bundleTopic, { qos: 0 });
    n += 1;
    await cfgSet('opCount', n);
    c.publish(
      opsTopic,
      await seal(opsTopic, { n, net, standalone, at: new Date().toISOString() }),
      {
        qos: 1,
      },
    );
    if (firstConnect && !reopen) {
      $('relay-out').textContent =
        `Connected over ${netWords(net)}. Now close the app and open it again.`;
      await record('relay-connect', { net });
    }
    firstConnect = false;
  });
  c.on('error', (err) => {
    $('relay-out').textContent = `The relay had a problem (${err.message}). It keeps trying.`;
  });
  $('relay-out').textContent = 'Connecting to the relay…';
  c.connect();
}

// --- 4. Calendar --------------------------------------------------------------------------------

const QUESTIONS = [
  [
    'alarm',
    "Open 'Phone check: alarm test'. What reminder does it show?",
    ['5 minutes before', '30 minutes before', 'None', 'Something else'],
  ],
  [
    'allday',
    "Open 'Phone check: all-day'. What reminder does it show?",
    ['9 AM that day', 'The day before', 'None', 'Something else'],
  ],
  ['daily-before', "What time does 'Phone check: daily 9 PM' show?", ['9:00 PM', 'Something else']],
  [
    'feed-shows',
    "Does the 'S2 feed' calendar show on the phone?",
    ['Yes, within minutes', 'Yes, later', 'No'],
  ],
  ['feed-skip', "Is there an 'S2 meds' on December 10?", ['No', 'Yes']],
  [
    'feed-moved',
    'On December 12, what does it show?',
    ["'S2 meds moved' at 8:00 PM", "'S2 meds' at 9:00 PM", 'Both', 'Something else'],
  ],
  [
    'feed-alarm',
    "Open 'S2 meds'. What reminder does it show?",
    ['10 minutes before', '30 minutes before', 'None', 'Something else'],
  ],
  [
    'daily-after',
    "After changing the time zone: what time does 'Phone check: daily 9 PM' show?",
    ['Still 9:00 PM', 'A different time'],
  ],
  [
    'feed-after',
    "After changing the time zone: what time does 'S2 meds' show?",
    ['Still 9:00 PM', 'A different time'],
  ],
];
function buildQuestions(answers) {
  const box = $('questions');
  for (const [q, text, options] of QUESTIONS) {
    const p = document.createElement('p');
    p.className = 'q';
    p.textContent = text;
    const row = document.createElement('div');
    const out = document.createElement('p');
    out.className = 'out';
    if (answers.has(q)) out.textContent = `Saved: ${answers.get(q)}`;
    for (const option of options) {
      const b = document.createElement('button');
      b.textContent = option;
      b.addEventListener('click', async () => {
        let a = option;
        if (option === 'Something else') {
          const typed = prompt('What does it show?');
          if (!typed) return;
          a = typed;
        }
        out.textContent = `Saved: ${a}`;
        await record('answer', { q, a });
      });
      row.append(b);
    }
    box.append(p, row, out);
  }
}

// --- 5. Offline save, 6. Sleep test -----------------------------------------------------------------

const b64urlBytes = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
async function allowNotifications() {
  const state = await Notification.requestPermission();
  await record('notify-permission', { state });
  if (state !== 'granted') {
    $('notify-out').textContent = 'Notifications are off. Allow them in the phone settings.';
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const s = await getSession(true);
  if (s && s.vapidPublic) {
    try {
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: b64urlBytes(s.vapidPublic),
        });
      }
      await post('/sub', sub.toJSON());
      await record('push-sub', { ok: true });
    } catch (err) {
      await record('push-sub', { ok: false, error: String(err && err.message) });
    }
  }
  let perm;
  try {
    perm = (await navigator.permissions.query({ name: 'periodic-background-sync' })).state;
  } catch {
    perm = 'unknown';
  }
  try {
    await reg.periodicSync.register('digest', { minInterval: 3600000 });
    await record('psync-register', { perm, ok: true });
  } catch (err) {
    await record('psync-register', { perm, ok: false, error: String(err && err.message) });
  }
  $('notify-out').textContent = 'Notifications on.';
}
async function saveEdit() {
  const at = new Date();
  await store('outbox', 'readwrite', (s) => s.add({ at: at.toISOString(), op: 'test edit' }));
  const reg = await navigator.serviceWorker.ready;
  await reg.sync.register('outbox');
  $('save-out').textContent =
    `Saved on the phone at ${clock(at)}. It goes out when the connection is back.`;
  await record('outbox-saved', { onLine: navigator.onLine });
}
async function sleepStart() {
  $('sleep-out').textContent =
    'Lock the screen, unplug the phone and leave it face down. ' +
    'The laptop sends two messages once the phone is in deep sleep.';
  try {
    await post('/sleep-start');
  } catch {
    await cfgSet('sleepPending', true);
  }
}
async function showLatest() {
  const log = (await allLog()).sort((a, b) => a.t.localeCompare(b.t));
  const sync = log.filter((e) => e.kind.startsWith('sync-')).at(-1);
  if (sync) {
    const when = clock(new Date(sync.t));
    $('save-out').textContent = {
      'sync-fired': `Trying to send it (${when}).`,
      'sync-flushed': `Sent to the laptop at ${when}.`,
      'sync-failed': `Couldn't send it yet (${when}). The phone tries again later.`,
    }[sync.kind];
  }
  const pushes = log.filter((e) => e.kind === 'push-shown');
  const box = $('pushes');
  box.textContent = '';
  for (const e of pushes) {
    const p = document.createElement('p');
    const label = e.tag === 'pc-normal' ? 'Normal message' : 'Urgent message';
    if (e.sentAt) {
      const later = Math.round((Date.parse(e.shownAt) - Date.parse(e.sentAt)) / 60000);
      p.textContent = `${label}: sent ${clock(new Date(e.sentAt))}, shown ${clock(new Date(e.shownAt))} (${later} min later)`;
    } else {
      p.textContent = `${label}: shown ${clock(new Date(e.shownAt))}`;
    }
    box.append(p);
  }
}

// --- start ---------------------------------------------------------------------------------------

const safely = (fn) => () =>
  fn().catch((err) => {
    $('send-out').textContent = `Something went wrong: ${err && err.message}`;
  });
$('scan').addEventListener('click', safely(scan));
$('scan-stop').addEventListener('click', () => {
  stopCamera();
  $('scan-out').textContent = 'Camera stopped.';
});
$('relay').addEventListener(
  'click',
  safely(() => startRelay(true)),
);
$('forget').addEventListener(
  'click',
  safely(() => forget('The test password is removed from this phone.')),
);
$('notify').addEventListener('click', safely(allowNotifications));
$('save').addEventListener('click', safely(saveEdit));
$('sleep').addEventListener('click', safely(sleepStart));
$('send').addEventListener(
  'click',
  safely(async () => {
    try {
      const n = await sendUnsent();
      $('send-out').textContent = `Sent ${n} items.`;
    } catch {
      $('send-out').textContent = "The laptop isn't reachable right now.";
    }
    showStatus();
  }),
);
channel.onmessage = () => void showLatest();
addEventListener('online', () => void retry());
addEventListener('offline', showStatus);
if (navigator.connection) navigator.connection.addEventListener('change', showStatus);
setInterval(() => void retry(), 30000);

async function boot() {
  showStatus();
  if ('serviceWorker' in navigator) await navigator.serviceWorker.register('/sw.js');
  const answers = new Map();
  for (const e of (await allLog()).sort((a, b) => a.t.localeCompare(b.t))) {
    if (e.kind === 'answer') answers.set(e.q, e.a);
  }
  buildQuestions(answers);
  const s = await cfgGet('session');
  if (s && Date.parse(s.expiresAt) < Date.now()) await cfgDel('session');
  await storage();
  await showLatest();
  await retry();
  await resumeRelay();
}
// A window that becomes visible resumes the relay test (taking the lock); a hidden one doesn't,
// so a tab Chrome restores in the background can't take the queued messages.
async function resumeRelay() {
  if (client || document.visibilityState !== 'visible') return;
  const s = await cfgGet('session');
  if (s && Date.parse(s.expiresAt) >= Date.now() && typeof (await cfgGet('lastSeq')) === 'number') {
    await startRelay(false);
  }
}
document.addEventListener('visibilitychange', () => void resumeRelay().catch(() => {}));
boot().catch((err) => {
  $('send-out').textContent = `Something went wrong: ${err && err.message}`;
});
