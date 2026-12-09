/**
 * A raw CDP client for Chrome on the device (residue C11-09; spike 3 §5): the host port is
 * forwarded to Chrome's `chrome_devtools_remote` socket, its targets are read from `/json/list`,
 * and each target is driven over Node's built-in `WebSocket`.
 */

/** The targets Chrome lists on the forwarded port (`[]` while Chrome isn't running). */
export async function listTargets(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/json/list`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return [];
    return await res.json();
  } catch {
    return [];
  }
}

/** Polls `/json/list` until a target matches `pred`, or throws after `timeoutMs`. */
export async function waitTarget(port, pred, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  let seen = [];
  while (Date.now() < deadline) {
    seen = await listTargets(port);
    const hit = seen.find(pred);
    if (hit) return hit;
    await sleep(1_000);
  }
  const names = seen.map((t) => `${String(t.type)} ${String(t.url)}`).join('; ') || 'none';
  throw new Error(`no ${what} target within ${String(timeoutMs)} ms (seen: ${names})`);
}

export function sleep(ms) {
  return new Promise((ok) => setTimeout(ok, ms));
}

/** Opens a CDP session on one target's WebSocket URL. */
export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => {
    ws.addEventListener('open', () => ok(), { once: true });
    ws.addEventListener('error', () => fail(new Error(`CDP connect failed: ${wsUrl}`)), {
      once: true,
    });
  });
  let next = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.fail(new Error(`${p.method}: ${JSON.stringify(msg.error)}`));
      else p.ok(msg.result);
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params);
    }
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) p.fail(new Error(`CDP socket closed during ${p.method}`));
    pending.clear();
  });

  const session = {
    send(method, params = {}, timeoutMs = 30_000) {
      const id = next++;
      return new Promise((ok, fail) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          fail(new Error(`${method}: no answer within ${String(timeoutMs)} ms`));
        }, timeoutMs);
        pending.set(id, {
          method,
          ok: (v) => {
            clearTimeout(timer);
            ok(v);
          },
          fail: (e) => {
            clearTimeout(timer);
            fail(e);
          },
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      const list = listeners.get(method) ?? [];
      list.push(fn);
      listeners.set(method, list);
    },
    /** Evaluates `expression` in the page, awaiting a promise; returns its JSON value. */
    async evaluate(expression, timeoutMs = 30_000) {
      const res = await session.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        timeoutMs,
      );
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error(`evaluate failed: ${d.exception?.description ?? d.text ?? 'exception'}`);
      }
      return res.result.value;
    },
    close() {
      try {
        ws.close();
      } catch {
        // already closed
      }
    },
  };
  return session;
}

/**
 * `ServiceWorker.dispatchSyncEvent` for the origin's registration, as trip-drive's `fireSync`
 * does in Playwright (residue C11-09); returns what CDP answered and the registration it used.
 */
export async function dispatchSync(session, origin, tag, lastChance) {
  const live = new Map();
  let found = () => undefined;
  const registration = new Promise((ok) => {
    found = ok;
  });
  session.on('ServiceWorker.workerRegistrationUpdated', (ev) => {
    for (const r of ev.registrations) {
      if (r.isDeleted) live.delete(r.registrationId);
      else live.set(r.registrationId, r.scopeURL);
    }
    for (const [id, scope] of live) if (new URL(scope).origin === origin) found(id);
  });
  await session.send('ServiceWorker.enable');
  let timer;
  const timeout = new Promise((_, fail) => {
    timer = setTimeout(() => {
      fail(new Error(`no service worker registration for ${origin}`));
    }, 10_000);
  });
  let registrationId;
  try {
    registrationId = await Promise.race([registration, timeout]);
  } finally {
    clearTimeout(timer);
  }
  const answer = await session.send('ServiceWorker.dispatchSyncEvent', {
    origin,
    registrationId,
    tag,
    lastChance,
  });
  await session.send('ServiceWorker.disable').catch(() => undefined);
  return { registrationId, answer };
}
