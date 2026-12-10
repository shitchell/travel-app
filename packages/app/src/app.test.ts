import { describe, expect, it } from 'vitest';
import { mountApp } from './app.js';

describe('@trip/app skeleton', () => {
  it('mounts the shell text into its root', () => {
    const root = { textContent: '' } as unknown as HTMLElement;
    mountApp(root);
    expect(root.textContent).toBe('Trip');
  });

  // SEC-3 (design:D88): a framed pairing route shows nothing of its own, not even the first text.
  const win = (hash: string, framed: boolean) => {
    const self = {};
    return { location: { hash }, self, top: framed ? {} : self } as unknown as Window;
  };

  it('writes nothing into the root for the pairing route when framed', () => {
    const root = { textContent: '' } as unknown as HTMLElement;
    mountApp(root, win('#/pair', true));
    expect(root.textContent).toBe('');
  });

  it('still writes the shell text for the pairing route unframed, and for other routes framed', () => {
    for (const w of [win('#/pair', false), win('#/', true)]) {
      const root = { textContent: '' } as unknown as HTMLElement;
      mountApp(root, w);
      expect(root.textContent).toBe('Trip');
    }
  });
});
