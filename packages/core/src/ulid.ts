/**
 * Monotonic ULIDs (DESIGN §13.1 "ULIDs are generated monotonically from the last persisted ID";
 * residue C7-10; `design:D10`): 26 symbols of Crockford's base 32, 10 for the time in ms, 16
 * random. Within one ms (or with the wall clock behind the last id) the random part of the last
 * id is incremented, so every id compares greater than the one before it.
 *
 * Pure, no `node:` imports: the app runs it too (`travel-app:P24`).
 */

/** Crockford's base 32: the digits, then A-Z without I, L, O and U. */
const ALPHABET = [
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter(
    (c) => !['I', 'L', 'O', 'U'].includes(c),
  ),
].join('');
const TIME_LEN = 10;
const RANDOM_LEN = 16;
const ULID_RE = new RegExp(`^[${ALPHABET}]{26}$`);

/** True for 26 symbols of the ULID alphabet (C7-10). */
export function isUlid(text: unknown): boolean {
  return typeof text === 'string' && ULID_RE.test(text);
}

function encodeTime(ms: number): string {
  let out = '';
  let rest = Math.floor(ms);
  for (let i = 0; i < TIME_LEN; i++) {
    out = (ALPHABET[rest % 32] ?? '0') + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** The ms in a ULID's first 10 symbols; NaN when `id` is not a ULID (C7-10). */
export function ulidTime(id: string): number {
  if (!isUlid(id)) return Number.NaN;
  let ms = 0;
  for (const c of id.slice(0, TIME_LEN)) ms = ms * 32 + ALPHABET.indexOf(c);
  return ms;
}

/** A base-32 string plus one, or null when it is all Z (no room left). */
function increment(text: string): string | null {
  const digits = Array.from({ length: text.length }, (_, i) => ALPHABET.indexOf(text.charAt(i)));
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = digits[i] ?? 0;
    if (d < 31) {
      digits[i] = d + 1;
      return digits.map((x) => ALPHABET[x] ?? '0').join('');
    }
    digits[i] = 0;
  }
  return null;
}

function randomPart(random: () => number): string {
  let out = '';
  for (let i = 0; i < RANDOM_LEN; i++) out += ALPHABET[Math.floor(random() * 32) % 32] ?? '0';
  return out;
}

/**
 * The next id after `last` (C7-10). When last's time is at or past `nowMs`, keeps last's time and
 * increments its random part; otherwise a fresh id at `nowMs`. Always greater than `last`.
 */
export function nextUlid(
  last: string | null,
  nowMs: number,
  random: () => number = Math.random,
): string {
  if (last !== null && isUlid(last)) {
    const lastMs = ulidTime(last);
    if (lastMs >= nowMs) {
      const next = increment(last.slice(TIME_LEN));
      // The random part ran out within one ms: move to the next ms to stay monotonic.
      if (next === null) return encodeTime(lastMs + 1) + randomPart(random);
      return last.slice(0, TIME_LEN) + next;
    }
  }
  return encodeTime(nowMs) + randomPart(random);
}
