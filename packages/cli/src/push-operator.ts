/**
 * `push-operator.json`: the push sender's operator credential on the CLI side (plan v0.2 C22a;
 * residue C22a-03). `trip reminders operator-init` writes it; C22b's `trip push` / `trip pair`
 * read it through `readPushOperator` to call the sender's operator routes.
 *
 * `<config dir>/push-operator.json` (0600): `{token}`, 32 random bytes in base64url. The sender
 * holds only its SHA-256 (`TRIP_SENDER_OPERATOR_SHA256`). A file readable by group or others is
 * refused unread, as `relay-credentials.json` is; no reason carries the token.
 */
import { randomBytes, createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

export const PUSH_OPERATOR_FILE = 'push-operator.json';

export type PushOperatorRead = { ok: true; token: string } | { ok: false; reason: string };

/** The operator credential in `<dir>/push-operator.json`, or why it can't be used. */
export function readPushOperator(dir: string): PushOperatorRead {
  const path = join(dir, PUSH_OPERATOR_FILE);
  if (!existsSync(path)) {
    return { ok: false, reason: `${path} does not exist; run trip reminders operator-init` };
  }
  if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
    return {
      ok: false,
      reason: `${path} is readable by other users: it holds the operator credential; run chmod 600 ${path} and retry`,
    };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ok: false, reason: `${path} is not JSON` };
  }
  const isDoc =
    typeof doc === 'object' &&
    doc !== null &&
    !Array.isArray(doc) &&
    Object.keys(doc).length === 1 &&
    typeof (doc as { token?: unknown }).token === 'string' &&
    /^[A-Za-z0-9_-]{43,}$/.test((doc as { token: string }).token);
  if (!isDoc)
    return { ok: false, reason: `${path} must be {"token": <base64url>} and nothing else` };
  return { ok: true, token: (doc as { token: string }).token };
}

export type OperatorInit =
  { ok: true; path: string; sha256: string } | { ok: false; code: 'exists'; message: string };

/**
 * Makes a fresh operator credential in `<dir>/push-operator.json` (0600; the dir 0700 when
 * created), refusing to overwrite one; returns its hex SHA-256, never the credential.
 */
export function initPushOperator(dir: string): OperatorInit {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, PUSH_OPERATOR_FILE);
  const token = randomBytes(32).toString('base64url');
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      return {
        ok: false,
        code: 'exists',
        message: `${path} already exists; it is not overwritten`,
      };
    }
    throw err;
  }
  try {
    writeSync(fd, `${JSON.stringify({ token })}\n`);
  } finally {
    closeSync(fd);
  }
  return { ok: true, path, sha256: createHash('sha256').update(token).digest('hex') };
}
