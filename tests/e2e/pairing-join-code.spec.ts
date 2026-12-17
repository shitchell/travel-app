/**
 * Plan v0.2 C20, spec H16 (DESIGN §12.4 "Hosts in a join code must be allowlisted", §10
 * "Overrides may only name allowlisted hosts", "Meta-CSP limits"; R7-10's UI half): the pairing
 * screen takes a join code as it takes a PAT, through the same paste field.
 *
 * The interface these tests fix (the implementer builds to it):
 * - the existing textbox "GitHub token" and button "Connect" take a `trip1:` join code (core
 *   `encodeJoinCode`); other text goes to the PAT intake as today;
 * - a join code is decoded with the runtime allowlist, core `buildAllowlist` over the page's
 *   `config.json` (the shared `dist-test/` build's config is empty); a refusal shows core's reason
 *   verbatim in a `role="alert"` element, so a relay host outside the allowlist shows §10's
 *   message, and nothing is stored;
 * - a taken join code is stored in IndexedDB `kv` (H15: never `localStorage`), as the code object
 *   or its `trip1:` text, under a key the implementer picks; no alert shows;
 * - a join code with no `relay` block starts no transport (H15: only a stored code with a relay
 *   does `import('mqtt')`): face B `state.transport()` (H14) reads `{lock: 'none', connected:
 *   false}`, and the page never loads the mqtt.js chunk;
 * - framed (`top !== self`), the screen still renders nothing of its own.
 *
 * Synthetic values only: room and key are repeated bytes, the relay host is under example.org.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import * as core from '@trip/core';
import { openSession, type Session } from './support/drive.js';
import { type AppServer, type AppWindow, ready, startApp } from './support/app.js';
import { mqttChunk } from './support/mqtt-chunk.js';
import { FIXTURES, serveDir } from './support/sw-session.js';

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 15_000 });

/** Synthetic room (16 bytes) and key (32 bytes), base64url. */
const ROOM = 'ICAgICAgICAgICAgICAgIA';
const KEY = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';
const RELAY_PASS = 'not-a-real-pass-c20';
/** A relay the shared build's empty config doesn't allowlist. */
const RELAY_URL = 'ws://relay.example.org';

const RELAYLESS = { v: 1 as const, room: ROOM, key: KEY };
const WITH_RELAY = {
  v: 1 as const,
  relay: { url: RELAY_URL, user: 'demo-relay', pass: RELAY_PASS },
  room: ROOM,
  key: KEY,
};
/** DESIGN §10's message for the relay host, written out (core `hostNotAllowed`). */
const REFUSED =
  "this deployment doesn't allow host relay.example.org; ask its operator to add it to extraHosts";
/** The PAT intake's refusal (review UX1): a join code must never get it. */
const NOT_A_TOKEN =
  "That doesn't look like a GitHub token. Copy it from GitHub again (it starts with github_pat_).";
const HEADING = { level: 2, name: 'Pair this device' } as const;

interface JoinCodeCore {
  encodeJoinCode: (code: object) => string;
  decodeJoinCode: (text: string) => { ok: true; code: unknown } | { ok: false; reason: string };
  encodePatPayload: (input: { token: string; expires: string | null }) => string;
}
const { encodeJoinCode, decodeJoinCode, encodePatPayload } = core as unknown as JoinCodeCore;

let app: AppServer | undefined;
const started = (): AppServer => {
  if (app === undefined) throw new Error('the app server did not start');
  return app;
};

test.beforeAll(async () => {
  app = await startApp({ bundle: false });
});

test.afterAll(async () => {
  await app?.close();
});

/** A fresh session at `#/pair`, with `config.json` replaced by `config` when given. */
async function openPairing(browser: Browser, config?: object): Promise<Session> {
  const a = started();
  const context = await browser.newContext();
  if (config !== undefined) {
    await context.route('**/config.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(config) }),
    );
  }
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const s = await openSession({
    browser: via,
    baseURL: a.url,
    path: new URL('#/pair', a.url).href,
  });
  await ready(s.page);
  await expect(s.page.getByRole('heading', HEADING)).toBeVisible();
  return s;
}

async function paste(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'GitHub token' }).fill(text);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

/** Every value in the app's IndexedDB `kv` store (DB `trip`), opened at its current version. */
function kvValues(page: Page): Promise<unknown[]> {
  return page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('trip');
        open.onerror = () => {
          reject(new Error(open.error?.message ?? 'indexedDB.open failed'));
        };
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve([]);
            return;
          }
          const req = db.transaction('kv', 'readonly').objectStore('kv').getAll();
          req.onsuccess = () => {
            db.close();
            resolve(req.result as unknown[]);
          };
          req.onerror = () => {
            db.close();
            reject(new Error(req.error?.message ?? 'kv getAll failed'));
          };
        };
      }),
  );
}

/** Whether `value` is the join code `code`, stored as the object or as its `trip1:` text. */
function isJoinCode(value: unknown, code: object): boolean {
  const want = decodeJoinCode(encodeJoinCode(code));
  let got: ReturnType<typeof decodeJoinCode>;
  if (typeof value === 'string') got = decodeJoinCode(value.trim());
  else if (typeof value === 'object' && value !== null) {
    try {
      got = decodeJoinCode(encodeJoinCode(value));
    } catch {
      return false;
    }
  } else return false;
  return got.ok && want.ok && JSON.stringify(got.code) === JSON.stringify(want.code);
}

async function storedJoinCode(page: Page, code: object): Promise<boolean> {
  return (await kvValues(page)).some((v) => isJoinCode(v, code));
}

/** All of `localStorage` and `sessionStorage`, as one text. */
function webStorageText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (st: Storage): string[] =>
      Array.from({ length: st.length }, (_, i) => {
        const k = st.key(i) ?? '';
        return `${k}=${st.getItem(k) ?? ''}`;
      });
    return [...dump(localStorage), ...dump(sessionStorage)].join('\n');
  });
}

function transportState(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const state = (window as unknown as AppWindow).__trip?.state as
      { transport?: () => unknown } | undefined;
    if (typeof state?.transport !== 'function') {
      throw new Error('the bridge has no state.transport() (H14) yet');
    }
    return await state.transport();
  });
}

/** The resources the page has loaded (its own, SW-served ones included), by path. */
function loadedPaths(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname),
  );
}

test.describe('H16: a join code on the pairing screen', () => {
  test('a relay-less join code pasted is taken as a join code: no alert, stored in IndexedDB kv, not in web storage', async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      const page = s.page;
      await paste(page, encodeJoinCode(RELAYLESS));
      await expect.poll(() => storedJoinCode(page, RELAYLESS), { timeout: 10_000 }).toBe(true);
      await expect(page.getByText(NOT_A_TOKEN)).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      const web = await webStorageText(page);
      expect(web).not.toContain(ROOM);
      expect(web).not.toContain(KEY);
    } finally {
      await s.close();
    }
  });

  test('a relay-less join code starts no transport: state.transport() is none and the mqtt.js chunk is never loaded', async ({
    browser,
  }) => {
    const chunk = `/${mqttChunk()}`;
    const s = await openPairing(browser);
    try {
      const page = s.page;
      await paste(page, encodeJoinCode(RELAYLESS));
      await expect.poll(() => storedJoinCode(page, RELAYLESS), { timeout: 10_000 }).toBe(true);
      expect(await transportState(page)).toEqual({ lock: 'none', connected: false });
      const paths = await loadedPaths(page);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.filter((p) => p.endsWith(chunk))).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("a join code whose relay the empty config doesn't allow shows §10's message verbatim in an alert, and stores nothing", async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      const page = s.page;
      await paste(page, encodeJoinCode(WITH_RELAY));
      const alert = page.getByRole('alert');
      await expect(alert).toHaveText(REFUSED);
      expect(await alert.innerText()).not.toContain(RELAY_PASS);
      expect(await alert.innerText()).not.toContain(KEY);
      const stored = JSON.stringify(await kvValues(page));
      expect(stored).not.toContain(ROOM);
      expect(stored).not.toContain(RELAY_PASS);
      expect(await webStorageText(page)).not.toContain(ROOM);
      // The screen stays as it was: the paste field is there for another try.
      await expect(page.getByRole('textbox', { name: 'GitHub token' })).toBeVisible();
    } finally {
      await s.close();
    }
  });

  test("the allowlist is the runtime one: with config.json's extraHosts naming the relay, the same join code is taken", async ({
    browser,
  }) => {
    const s = await openPairing(browser, { v: 1, extraHosts: [RELAY_URL] });
    try {
      const page = s.page;
      await paste(page, encodeJoinCode(WITH_RELAY));
      await expect.poll(() => storedJoinCode(page, WITH_RELAY), { timeout: 10_000 }).toBe(true);
      await expect(page.getByText(REFUSED)).toHaveCount(0);
      await expect(page.getByText(NOT_A_TOKEN)).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('a damaged join code is refused with core\'s reason in an alert, not as "not a GitHub token"', async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      const page = s.page;
      await paste(page, 'trip1:{"v":1');
      await expect(page.getByRole('alert')).toHaveText('the code after the prefix is not JSON');
      await expect(page.getByText(NOT_A_TOKEN)).toHaveCount(0);
    } finally {
      await s.close();
    }
  });
});

test.describe('H16: the PAT forms still work as today', () => {
  test('a pasted trippat1: pairing code is taken: "Token ready (expires …)"', async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      await paste(
        s.page,
        encodePatPayload({ token: 'not-a-real-token-c20', expires: '2027-01-31' }),
      );
      await expect(s.page.getByRole('status')).toHaveText('Token ready (expires 2027-01-31)');
    } finally {
      await s.close();
    }
  });

  test('a pasted raw github_pat_ token is taken: "Token ready (expiry unknown)"', async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      await paste(s.page, 'github_pat_demo_test_c20');
      await expect(s.page.getByRole('status')).toHaveText('Token ready (expiry unknown)');
    } finally {
      await s.close();
    }
  });

  test('text that is neither a join code nor a token is still refused as not a GitHub token', async ({
    browser,
  }) => {
    const s = await openPairing(browser);
    try {
      await paste(s.page, 'hello there');
      await expect(s.page.getByRole('alert')).toHaveText(NOT_A_TOKEN);
    } finally {
      await s.close();
    }
  });
});

test.describe('H16: framed, the screen still renders nothing (DESIGN §10 "Meta-CSP limits")', () => {
  test('the pairing route framed on another origin has no heading, textbox, button or alert', async ({
    browser,
  }) => {
    const fixture = await serveDir(join(FIXTURES, 'framing'));
    const s = await openSession({ browser, baseURL: fixture.url });
    try {
      const url = new URL(fixture.url);
      url.searchParams.set('app', started().url);
      await s.page.goto(url.href);
      await expect
        .poll(() => s.page.frame({ name: 'pairing' })?.url() ?? '')
        .toContain(started().url);
      const frame = s.page.frame({ name: 'pairing' });
      if (frame === null) throw new Error('no pairing frame');
      await frame.waitForFunction(
        () => typeof (window as unknown as AppWindow).__trip?.state?.ready === 'function',
        undefined,
        { timeout: 10_000 },
      );
      await frame.evaluate(async () => {
        await (
          window as unknown as { __trip: { state: { ready(): Promise<void> } } }
        ).__trip.state.ready();
      });
      // Not vacuous: the control frame (the start route) does render.
      const control = s.page.frameLocator('iframe[name="control"]');
      await expect(control.getByText('Not paired')).toBeVisible({ timeout: 10_000 });
      const pairing = s.page.frameLocator('iframe[name="pairing"]');
      await expect(pairing.getByRole('heading', HEADING)).toHaveCount(0);
      await expect(pairing.getByRole('textbox')).toHaveCount(0);
      await expect(pairing.getByRole('button')).toHaveCount(0);
      await expect(pairing.getByRole('alert')).toHaveCount(0);
    } finally {
      await s.close();
      await fixture.close();
    }
  });
});
