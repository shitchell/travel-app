// Writes the phone check's results (markdown, overwritten) from <work>/events.jsonl,
// <work>/session.json (no secrets: no key, no password) and <work>/notes.md. Each section
// starts with a plain one-line answer, then the supporting event lines.
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfig } from './lib/env.mjs';

const cfg = resolveConfig();
const W = cfg.PHONE_CHECK_DIR;
const OUT = cfg.PHONE_CHECK_RESULTS;

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const session = readJson(path.join(W, 'session.json')) || {};
const events = [];
try {
  for (const line of fs.readFileSync(path.join(W, 'events.jsonl'), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // a torn line: skip it
    }
  }
} catch {
  // no events
}
let notes = '';
try {
  notes = fs.readFileSync(path.join(W, 'notes.md'), 'utf8');
} catch {
  // no notes
}

const of = (...kinds) => events.filter((e) => kinds.includes(e.kind));
const time = (t) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? String(t) : d.toISOString().slice(11, 19);
};
// A phone event's own time (it may reach the laptop much later, e.g. one saved offline).
const at = (e) => e.phoneT || e.t;
const yesNo = (b) => (b ? 'yes' : 'no');
const net = (n) =>
  ({ wifi: 'Wi-Fi', cellular: 'mobile data', none: 'offline' })[n] || n || 'unknown';
const secs = (ms) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : 'unknown');
const mins = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);
const SKIP = new Set(['t', 'src', 'kind', 'id', 'phoneT', 'key', 'pass', 'password']);
const detail = (e) =>
  Object.entries(e)
    .filter(([k]) => !SKIP.has(k))
    .map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join(', ');
const lines = (list) => list.map((e) => `- ${time(e.t)} ${e.src || ''} ${e.kind}: ${detail(e)}`);

const out = [];
const section = (title, answer, support = []) => {
  out.push(`## ${title}`, '', answer, '');
  if (support.length) out.push(...support, '');
};

out.push('# Phone check results', '');
out.push(`Written ${new Date().toISOString()}.`);
if (session.startedAt) {
  out.push(
    `Session started ${session.startedAt}; room ${session.room}; port ${session.port}; phone ${session.serial || 'unknown'}.`,
  );
}
out.push('');

// E3 storage
{
  const st = of('storage');
  const tab = st.filter((e) => !e.standalone).at(-1);
  const app = st.filter((e) => e.standalone).at(-1);
  const apk = of('webapk-installed').at(-1);
  const answer = st.length
    ? [
        `In a browser tab: storage kept ${tab ? yesNo(tab.after) : 'not done'}.`,
        `As the installed app: storage kept ${app ? yesNo(app.after) : 'not done'}.`,
        apk ? `Installed app package: ${apk.pkg}.` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : 'not done';
  section('E3 Storage (step 1)', answer, lines([...st, ...of('webapk-installed')]));
}

// E5 scan
{
  const phone = of('scan').filter((e) => e.src === 'phone');
  const last = phone.at(-1);
  let answer = 'not done';
  if (last && last.value === undefined) answer = 'The phone has no built-in code reader.';
  else if (last) {
    answer =
      `Read ${last.value}; matches the laptop: ${yesNo(last.match)}; read in ${secs(last.msToRead)}.` +
      (last.formats ? ` Formats the phone reads: ${[].concat(last.formats).join(', ')}.` : '');
  }
  section('E5 Scan (step 2)', answer, lines(of('scan')));
}

// E1 relay
{
  const reopens = of('relay-reopen');
  const ops = of('relay-op');
  const answer = reopens.length
    ? reopens
        .map(
          (e) =>
            `Reopened over ${net(e['net'])}: sent while closed ${e.expected}, received ${e.received}, ` +
            `missing ${(e.missing || []).length}, doubled ${e.doubled}, first message after ${secs(e.msToFirst)}.`,
        )
        .join(' ')
    : of('relay-connect').length
      ? 'Connected, but never reopened: not done.'
      : 'not done';
  const opLine = ops.length
    ? `The laptop got ${ops.length} message(s) from the phone: ${ops.map((e) => net(e['net'])).join(', ')}.`
    : 'The laptop got no messages from the phone.';
  section('E1 Relay (step 3)', answer, [
    `- ${opLine}`,
    ...lines([...of('relay-start', 'relay-connect', 'relay-done'), ...reopens, ...ops]),
  ]);
}

// E2 calendar
{
  const Q = {
    alarm: "'Phone check: alarm test' reminder",
    allday: "'Phone check: all-day' reminder",
    'daily-before': "'Phone check: daily 9 PM' time",
    'feed-shows': 'The feed calendar shows on the phone',
    'feed-skip': "An 'S2 meds' on December 10",
    'feed-moved': 'December 12 shows',
    'feed-alarm': "'S2 meds' reminder",
    'daily-after': "After the time zone change: 'Phone check: daily 9 PM'",
    'feed-after': "After the time zone change: 'S2 meds'",
  };
  const answers = of('answer');
  const latest = new Map();
  for (const e of answers) latest.set(e.q, e);
  const rows = Object.entries(Q).map(([q, label]) => {
    const e = latest.get(q);
    return `- ${label}: ${e ? e.a : 'not done'}`;
  });
  section(
    'E2 Calendar (step 4)',
    answers.length ? `${latest.size} of ${Object.keys(Q).length} questions answered.` : 'not done',
    [...rows, ...lines(answers)],
  );
}

// E4 offline save, sleep test, periodic sync
{
  const saved = of('outbox-saved').at(-1);
  const fired = of('sync-fired').at(-1);
  const flushed = of('flush').at(-1);
  const failed = of('sync-failed').length;
  let answer = 'not done';
  if (saved) {
    answer = `Saved at ${time(at(saved))} (phone time)`;
    answer += fired
      ? `; sync first fired at ${time(at(of('sync-fired')[0]))}`
      : '; sync never fired';
    if (failed) answer += `; ${failed} attempt(s) couldn't reach the laptop`;
    answer += flushed
      ? `; reached the laptop at ${time(flushed.t)}, ${Math.round((Date.parse(flushed.t) - Date.parse(at(saved))) / 1000)} s after it was saved.`
      : '; never reached the laptop.';
  }
  section(
    'E4 Offline save, sleep test and background refresh (steps 5 and 6)',
    `Offline save: ${answer}`,
    lines(of('outbox-saved', 'sync-fired', 'sync-flushed', 'sync-failed', 'flush')),
  );

  const sent = of('push-sent');
  const shown = of('push-shown');
  const pushRows = sent.map((p) => {
    const s = shown.find((x) => x.tag === p.tag);
    const label = p.urgency === 'high' ? 'Urgent message' : 'Normal message';
    if (!s) return `- ${label}: sent ${time(p.sentAt)} (answer ${p.status}), never shown.`;
    return `- ${label}: sent ${time(p.sentAt)} (answer ${p.status}), shown ${time(s.shownAt)} (${mins(p.sentAt, s.shownAt)} min later).`;
  });
  const deep = of('sleep-state').some((e) => e.deep === 'IDLE');
  const trig = of('push-trigger').at(-1);
  const sleepAnswer = of('sleep-start').length
    ? `Deep sleep seen: ${yesNo(deep)}.` +
      (trig && !trig.deepSeen
        ? ` Pushes sent without deep sleep (phone reachable: ${yesNo(trig.reachable)}).`
        : '') +
      ` Messages sent: ${sent.length}; shown: ${shown.length}.`
    : 'not done';
  section('E4 Sleep test', sleepAnswer, [
    ...pushRows,
    ...lines(
      of('sleep-start', 'sleep-state', 'push-trigger', 'push-sent', 'push-shown', 'sleep-end'),
    ),
  ]);

  const reg = of('psync-register').at(-1);
  const ran = of('psync-ran');
  section(
    'E4 Background refresh',
    reg
      ? `Permission: ${reg.perm}; registered: ${yesNo(reg.ok)}; runs seen: ${ran.length}.`
      : 'not done',
    lines(of('notify-permission', 'push-sub', 'psync-register', 'psync-schedule', 'psync-ran')),
  );
}

// token test
{
  const t = of('token-test').at(-1);
  section(
    'Token test',
    t
      ? `${t.answer} (wait-ci exit ${t.waitExit}${t.runUrl ? `; run ${t.runUrl}` : ''}).`
      : 'not done',
    lines(of('token-test')),
  );
}

// notes, verbatim (only when something was typed after a `>`)
const typed = /^>\s*\S/m.test(notes) || (notes.trim() !== '' && !/^>\s*$/m.test(notes));
section(
  "The owner's notes",
  typed ? 'Copied as typed:' : 'none typed',
  typed ? ['```text', notes.replace(/\s+$/, ''), '```'] : [],
);

// cleanup
{
  const c = of('cleanup-relay', 'cleanup-phone');
  section(
    'Cleanup',
    c.length ? c.map((e) => e.line || (e.ok ? 'done' : 'not done')).join(' ') : 'not done',
    lines(c),
  );
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out.join('\n'));
console.log(`Results written to ${OUT}.`);
