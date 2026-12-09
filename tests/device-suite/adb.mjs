/**
 * The native layer the device suite needs (BUILD §5.4): `adb` calls against the device that
 * `scripts/avd-run` booted (it exports `ANDROID_SERIAL`, which `adb` reads), each bounded.
 */
import { execFile } from 'node:child_process';

/** Runs `adb <args>`; resolves `{code, stdout, stderr}` (stdout as a Buffer when `raw`). */
export function adb(args, { timeoutMs = 30_000, raw = false } = {}) {
  return new Promise((ok) => {
    execFile(
      'adb',
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        encoding: raw ? 'buffer' : 'utf8',
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        ok({ code, stdout, stderr: String(stderr) });
      },
    );
  });
}

/** `adb shell <args>`, its stdout trimmed; throws on a non-zero exit unless `check` is false. */
export async function shell(args, { check = true, timeoutMs = 30_000 } = {}) {
  const res = await adb(['shell', ...args], { timeoutMs });
  if (check && res.code !== 0) {
    throw new Error(`adb shell ${args.join(' ')} exited ${String(res.code)}: ${res.stderr}`);
  }
  return String(res.stdout).trim();
}

/** The installed WebAPK packages (`org.chromium.webapk.*`), sorted. */
export async function webapks() {
  const out = await shell(['pm', 'list', 'packages'], { check: false });
  return out
    .split('\n')
    .map((l) => l.trim().replace(/^package:/, ''))
    .filter((p) => p.startsWith('org.chromium.webapk.'))
    .sort();
}

/** Airplane mode on or off, then the setting read back (`'1'` or `'0'`). */
export async function airplane(on) {
  await shell(['cmd', 'connectivity', 'airplane-mode', on ? 'enable' : 'disable'], {
    check: false,
  });
  return shell(['settings', 'get', 'global', 'airplane_mode_on'], { check: false });
}

/** A PNG of the screen (`screencap -p`), as bytes. */
export async function screenshot() {
  const res = await adb(['exec-out', 'screencap', '-p'], { raw: true, timeoutMs: 30_000 });
  if (res.code !== 0) throw new Error(`screencap exited ${String(res.code)}`);
  return res.stdout;
}

/** The native accessibility tree as XML (`uiautomator dump`), for Chrome's own menus only. */
export async function uiDump() {
  await shell(['uiautomator', 'dump', '/sdcard/trip-ui.xml'], { check: false, timeoutMs: 30_000 });
  return shell(['cat', '/sdcard/trip-ui.xml'], { check: false });
}

function attr(node, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(node);
  return m ? m[1] : '';
}

/** The nodes of a dump whose text or content-desc matches `re`, with their middle points. */
export function findNodes(xml, re) {
  const out = [];
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const node = m[0];
    const label = `${attr(node, 'text')}|${attr(node, 'content-desc')}`;
    if (!re.test(attr(node, 'text')) && !re.test(attr(node, 'content-desc'))) continue;
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr(node, 'bounds'));
    if (!b) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    out.push({ label, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) });
  }
  return out;
}

export async function tap(x, y) {
  await shell(['input', 'tap', String(x), String(y)]);
}
