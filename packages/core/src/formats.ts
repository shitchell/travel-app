/**
 * The restricted dialect's fixed format list (residue R3-02) and a check for each, added to Ajv
 * with `addFormat`. Interim until `ajv-formats` lands (residue R3-05): RFC 3339 for `date`,
 * `time` and `date-time` (a calendar check for dates, a zone required on times), RFC 3986's
 * absolute-URI shape for `uri`.
 */

export type FormatName = 'date' | 'time' | 'date-time' | 'uri';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;
/** A scheme, a colon, then no whitespace and none of the characters RFC 3986 excludes. */
const URI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"{}|\\^`]*$/;

function isDate(value: string): boolean {
  const m = DATE.exec(value);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function isTime(value: string): boolean {
  const m = TIME.exec(value);
  if (m === null) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3]);
  // RFC 3339 allows a leap second (60).
  if (hour > 23 || minute > 59 || second > 60) return false;
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59)) return false;
  return true;
}

function isDateTime(value: string): boolean {
  const t = value.search(/[Tt]/);
  if (t < 0) return false;
  return isDate(value.slice(0, t)) && isTime(value.slice(t + 1));
}

function isUri(value: string): boolean {
  return URI.test(value);
}

/** The four formats a schema may name, each with its check. */
export const FORMATS: Readonly<Record<FormatName, (value: string) => boolean>> = {
  date: isDate,
  time: isTime,
  'date-time': isDateTime,
  uri: isUri,
};
