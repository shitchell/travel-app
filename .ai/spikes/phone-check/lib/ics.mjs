// The phone check's import file: three events testing how the phone's calendar treats reminders.
// makeIcs(now) -> CRLF text. Run directly, it prints makeIcs(new Date()).
import { fileURLToPath } from 'node:url';

const pad = (n) => String(n).padStart(2, '0');
const utcStamp = (d) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
  `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const utcDate = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const localDate = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

// Folds a line at 75 octets (RFC 5545 3.1), never inside a UTF-8 sequence.
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    const limit = out.length ? 74 : 75;
    if (bytes + n > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const alarm = (trigger) => [
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:Reminder',
  `TRIGGER:${trigger}`,
  'END:VALARM',
];

export function makeIcs(now) {
  const stamp = utcStamp(now);
  const five = 5 * 60 * 1000;
  const later = now.getTime() + 2 * 3600 * 1000;
  const alarmStart = new Date(later + ((five - (later % five)) % five));
  const alarmEnd = new Date(alarmStart.getTime() + 30 * 60 * 1000);
  const day = 24 * 3600 * 1000;
  const tomorrow = new Date(now.getTime() + day);
  const dayAfter = new Date(now.getTime() + 2 * day);
  const today = localDate(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//travel-app//phone check//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Phone check',
    'BEGIN:VEVENT',
    'UID:pc-alarm',
    `DTSTAMP:${stamp}`,
    `DTSTART:${utcStamp(alarmStart)}`,
    `DTEND:${utcStamp(alarmEnd)}`,
    'SUMMARY:Phone check: alarm test',
    'DESCRIPTION:A one-off event with its own reminder five minutes before.',
    ...alarm('-PT5M'),
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:pc-allday',
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${utcDate(tomorrow)}`,
    `DTEND;VALUE=DATE:${utcDate(dayAfter)}`,
    'SUMMARY:Phone check: all-day',
    'DESCRIPTION:An all-day event with its own reminder at 9 AM that day.',
    ...alarm('PT9H'),
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:pc-daily',
    `DTSTAMP:${stamp}`,
    `DTSTART:${today}T210000`,
    `DTEND:${today}T211500`,
    'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:Phone check: daily 9 PM',
    'DESCRIPTION:A daily event at 9 PM in whatever time zone the phone is in.',
    ...alarm('-PT10M'),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(makeIcs(new Date()));
}
