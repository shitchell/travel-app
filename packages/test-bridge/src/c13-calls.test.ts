/**
 * C13's bridge calls (BUILD-v2 §5.2 "`state.settings.resolve(key)` (with the winning layer),
 * `layout.instances()`, `widgets.list()`" and "drives the same code paths the UI uses. It's never a
 * parallel implementation"; spec-gate digest `.ai/c13-spec.md` S3, L4, W1, GAP-L3).
 *
 * `installBridge(win, app)` hands the app's own hooks through unchanged: `state.settings.resolve`
 * (inside `state`), `layout.instances`, `layout.source` and `widgets.list`. With no app (a page
 * with no shell) neither `layout` nor `widgets` exists.
 */
import { describe, expect, it } from 'vitest';
import { installBridge } from './index.js';
import type { AppHooks, BridgeHost } from './index.js';

function win(): BridgeHost {
  return { Date, indexedDB: {} as IDBFactory, navigator: {} };
}

const resolve = (key: string) => Promise.resolve({ key, value: 4, layer: 'built-in' });
const instances = () =>
  Promise.resolve([{ page: 'home', id: 'collections', w: 'CollectionIndex', props: {} }]);
const source = () => Promise.resolve('default' as const);
const builtinPages = () => Promise.resolve(['diagnostics']);
const list = () => Promise.resolve([{ name: 'Stack', version: 1 }]);

function hooks(): AppHooks {
  return {
    token: { set: () => Promise.resolve(), get: () => Promise.resolve(null) },
    source: { set: () => Promise.resolve(), get: () => Promise.resolve(null) },
    outbox: { enqueue: () => Promise.resolve(null) },
    state: {
      ready: () => Promise.resolve(),
      device: () => Promise.resolve(null),
      outbox: () => Promise.resolve([]),
      diagnostics: () => Promise.resolve(null),
      transport: () => Promise.resolve({ lock: 'none' as const, connected: false }),
      bundle: () => Promise.resolve(null),
      resolvedTrip: () => Promise.resolve(null),
      settings: { resolve },
    },
    sync: { flush: () => Promise.resolve(null) },
    layout: { instances, source, builtinPages },
    widgets: { list },
  };
}

describe("installBridge passes C13's app hooks through unchanged", () => {
  it('state.settings.resolve is the app hook itself, answering {key, value, layer}', async () => {
    const bridge = installBridge(win(), hooks());
    expect(bridge.state?.settings.resolve).toBe(resolve);
    expect(await bridge.state?.settings.resolve('ui.tab_cap')).toEqual({
      key: 'ui.tab_cap',
      value: 4,
      layer: 'built-in',
    });
  });

  it('layout.instances and layout.source are the app hooks themselves', async () => {
    const bridge = installBridge(win(), hooks());
    expect(bridge.layout?.instances).toBe(instances);
    expect(bridge.layout?.source).toBe(source);
    expect(await bridge.layout?.instances()).toEqual([
      { page: 'home', id: 'collections', w: 'CollectionIndex', props: {} },
    ]);
    expect(await bridge.layout?.source()).toBe('default');
  });

  it('widgets.list is the app hook itself', async () => {
    const bridge = installBridge(win(), hooks());
    expect(bridge.widgets?.list).toBe(list);
    expect(await bridge.widgets?.list()).toEqual([{ name: 'Stack', version: 1 }]);
  });

  it('the installed window.__trip is the same bridge', () => {
    const w = win();
    const bridge = installBridge(w, hooks());
    expect(w.__trip).toBe(bridge);
    expect(w.__trip?.layout?.instances).toBe(instances);
  });

  it('with no app, there is no layout and no widgets group', () => {
    const bridge = installBridge(win());
    expect(bridge.layout).toBeUndefined();
    expect(bridge.widgets).toBeUndefined();
    expect(bridge.state).toBeUndefined();
  });
});
